/**
 * Where the money should sit, and what to do about it.
 *
 * Pure: quotes in, moves out, no network and no wallet. That is deliberate — the
 * decision is the part that has to be reviewable, and it is the part that is
 * easiest to get wrong in a way nobody notices until a withdrawal does not fill.
 *
 * The rules exist because each of them prevents a specific way of losing money:
 *
 * - `keepLiquid` — a treasury that has to fund tomorrow's payouts cannot be 100%
 *   invested, however good the rate.
 * - `maxPerVenuePct` — one contract's failure should not be the whole balance.
 * - `maxUtilBps` — a pool at 97% utilisation is a rate you cannot leave.
 * - `apyEdgeBps` — moving costs a fee and a transaction; a 3 bps improvement is
 *   not worth either, and churn is how routers lose money quietly.
 * - `minMove` — rounding and dust are not worth a signature.
 */
import { toBps } from './rate'
import { freeLiquidity, type VenueQuote } from './types'

export interface Policy {
  /** Share of the deployable balance any single venue may hold, 0–100. */
  maxPerVenuePct: number
  /** Never route into a venue whose rate is below this, in bps. */
  minApyBps: number
  /** Refuse venues lent out beyond this, in bps (9000 = 90%). */
  maxUtilBps: number
  /** Never move less than this, in asset decimals. */
  minMove: bigint
  /** Only rebalance when the target beats the current venue by this, in bps. */
  apyEdgeBps: number
  /** Keep this much undeployed so payouts can clear without a withdrawal. */
  keepLiquid: bigint
}

export const DEFAULT_POLICY: Policy = {
  maxPerVenuePct: 60,
  minApyBps: 25,
  maxUtilBps: 9000,
  minMove: 1_000_000n,
  apyEdgeBps: 50,
  keepLiquid: 0n,
}

export interface Position {
  venueId: string
  amount: bigint
}

export interface Move {
  /** A venue id, or `idle` for the uninvested balance. */
  from: string
  to: string
  amount: bigint
  reason: string
}

export interface Plan {
  /** The allocation the policy asks for, in asset decimals. */
  targets: Array<{ venueId: string; amount: bigint; apyBps: number }>
  /** Ordered work: withdrawals before deposits, so a move never needs a float. */
  moves: Move[]
  /** Venues considered and rejected, with the reason. */
  skipped: Array<{ venueId: string; why: string }>
  /** Things a person should know before signing. */
  notes: string[]
}

const pctOf = (amount: bigint, pct: number): bigint => (amount * BigInt(Math.round(pct * 100))) / 10_000n

export function planRebalance(input: {
  balance: bigint
  positions: Position[]
  quotes: VenueQuote[]
  policy?: Partial<Policy>
}): Plan {
  const policy: Policy = { ...DEFAULT_POLICY, ...input.policy }
  const notes: string[] = []
  const skipped: Plan['skipped'] = []

  const held = new Map(input.positions.map((position) => [position.venueId, position.amount]))
  const deployable = input.balance > policy.keepLiquid ? input.balance - policy.keepLiquid : 0n
  if (policy.keepLiquid > 0n) {
    notes.push(`keeping ${policy.keepLiquid} liquid for payouts`)
  }

  const eligible = input.quotes
    .filter((quote) => {
      if (!quote.available) {
        skipped.push({ venueId: quote.venue.id, why: quote.unavailableReason ?? 'unavailable' })
        return false
      }
      if (quote.supplyApr === 0n) {
        skipped.push({ venueId: quote.venue.id, why: 'pays nothing — no borrowers' })
        return false
      }
      const apyBps = toBps(quote.supplyApr)
      if (apyBps < policy.minApyBps) {
        skipped.push({ venueId: quote.venue.id, why: `${apyBps.toFixed(0)} bps is below the ${policy.minApyBps} bps floor` })
        return false
      }
      if (toBps(quote.utilisation) > policy.maxUtilBps) {
        skipped.push({
          venueId: quote.venue.id,
          why: `${(toBps(quote.utilisation) / 100).toFixed(1)}% utilised — the exit is not there`,
        })
        return false
      }
      return true
    })
    .sort((left, right) => (right.supplyApr > left.supplyApr ? 1 : right.supplyApr < left.supplyApr ? -1 : 0))

  if (eligible.length === 0) {
    notes.push('no venue clears the policy, so nothing moves')
    return { targets: [], moves: [], skipped, notes }
  }

  // Greedy fill by rate, capped by the concentration rule and by how much the
  // venue could actually pay out if the position had to leave today.
  const targets: Plan['targets'] = []
  let remaining = deployable
  for (const quote of eligible) {
    if (remaining <= 0n) break
    const cap = pctOf(deployable, policy.maxPerVenuePct)
    const liquidity = freeLiquidity(quote) / 2n
    const room = cap < liquidity ? cap : liquidity
    const amount = room < remaining ? room : remaining
    if (amount < policy.minMove) continue
    targets.push({ venueId: quote.venue.id, amount, apyBps: toBps(quote.supplyApr) })
    remaining -= amount
  }

  if (remaining > policy.minMove) {
    notes.push(`${remaining} stays idle: every eligible venue is at its concentration or liquidity cap`)
  }

  // Decide the deposits worth making first, then let the withdrawals follow.
  // The other order strands money in idle: a withdrawal is emitted to fund a
  // deposit, the deposit is then filtered out for not being worth its fee, and
  // the balance sits uninvested with nothing on screen to explain it.
  const wanted = new Map(targets.map((target) => [target.venueId, target.amount]))
  const apyOf = new Map(input.quotes.map((quote) => [quote.venue.id, toBps(quote.supplyApr)]))

  for (const target of targets) {
    const current = held.get(target.venueId) ?? 0n
    if (target.amount <= current + policy.minMove) continue
    const source = [...held.entries()].find(
      ([venueId, amount]) => venueId !== target.venueId && amount > (wanted.get(venueId) ?? 0n) + policy.minMove,
    )
    if (!source) continue
    const edge = target.apyBps - (apyOf.get(source[0]) ?? 0)
    if (edge < policy.apyEdgeBps) {
      notes.push(
        `leaving ${source[0]} for ${target.venueId} buys ${edge.toFixed(0)} bps, under the ${policy.apyEdgeBps} bps bar`,
      )
      // Nothing moves, so the venue that would have funded it keeps its money:
      // withdrawing to idle to fund a move that is not happening loses yield.
      wanted.set(target.venueId, current)
      wanted.set(source[0], held.get(source[0]) ?? 0n)
    }
  }

  const finalTargets = [...wanted.entries()]
    .filter(([, amount]) => amount > 0n)
    .map(([venueId, amount]) => ({ venueId, amount, apyBps: apyOf.get(venueId) ?? 0 }))

  const surplus = new Map<string, bigint>()
  for (const [venueId, amount] of held) {
    const target = wanted.get(venueId) ?? 0n
    if (amount > target + policy.minMove) surplus.set(venueId, amount - target)
  }

  const moves: Move[] = []
  // Out first: a deposit that depends on a withdrawal landing is a transaction
  // that fails on a busy ledger.
  for (const [venueId, amount] of surplus) {
    moves.push({
      from: venueId,
      to: 'idle',
      amount,
      reason: (wanted.get(venueId) ?? 0n) === 0n ? 'no longer clears the policy' : 'above its target weight',
    })
  }

  for (const target of finalTargets) {
    const current = held.get(target.venueId) ?? 0n
    if (target.amount <= current + policy.minMove) continue
    const source = [...surplus.keys()][0] ?? 'idle'
    moves.push({
      from: source,
      to: target.venueId,
      amount: target.amount - current,
      reason: `${target.apyBps.toFixed(0)} bps, the best that clears the policy`,
    })
  }

  if (moves.length === 0) {
    notes.push('already where the policy wants it — no move worth its fee')
  }

  return { targets: finalTargets, moves, skipped, notes }
}
