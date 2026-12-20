import type { CeilingSpec } from '../wallets/policy.ts'
import { AccountError } from './errors.ts'

export interface AccountLimits {
  perTransactionUsd: number
  dailyUsd: number
  hourlyCount: number
  assets: string[]
}

export const DEFAULT_ACCOUNT_LIMITS: AccountLimits = {
  perTransactionUsd: 200,
  dailyUsd: 500,
  hourlyCount: 10,
  assets: ['USDC', 'XLM'],
}

/**
 * The ceiling sits above the product limit on purpose. Our layer refuses first,
 * so a bug here is bounded by the gap rather than by the whole balance, and
 * changing our own limits never needs a vendor approval to stay safe. A ceiling
 * below the limit would make our own UX lie about what is possible.
 */
export const CEILING_HEADROOM = 1.25

export function ceilingFor(limits: AccountLimits): CeilingSpec {
  return {
    perTransactionUsd: round2(limits.perTransactionUsd * CEILING_HEADROOM),
    dailyUsd: round2(limits.dailyUsd * CEILING_HEADROOM),
    hourlyCount: limits.hourlyCount,
    assets: limits.assets,
    autoApproveKeyId: process.env.FYSTACK_API_KEY_ID?.trim() || null,
  }
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100
}

export function assertLimits(limits: AccountLimits): void {
  if (limits.perTransactionUsd <= 0 || limits.dailyUsd <= 0 || limits.hourlyCount <= 0) {
    throw new AccountError('INVALID_LIMITS', 'limits must be positive')
  }
  if (limits.perTransactionUsd > limits.dailyUsd) {
    throw new AccountError('INVALID_LIMITS', 'the per-payout limit cannot exceed the daily limit')
  }
  if (limits.assets.length === 0) {
    throw new AccountError('INVALID_LIMITS', 'at least one asset must be allowed')
  }
  for (const asset of limits.assets) {
    if (!/^[A-Z0-9]{2,12}$/.test(asset)) {
      throw new AccountError('INVALID_LIMITS', `${asset} is not an asset symbol`)
    }
  }
}

export function usdValue(assetId: string, amount: string): number | null {
  const symbol = assetSymbol(assetId)
  const quantity = Number(amount)
  if (!Number.isFinite(quantity) || quantity <= 0) return null

  if (symbol === 'USDC') return quantity
  if (symbol === 'XLM') {
    const rate = Number(process.env.XLM_USD_RATE ?? '0.1183')
    if (!Number.isFinite(rate) || rate <= 0) return null
    return quantity * rate
  }
  return null
}

/**
 * Accepts either the vendor's asset id or a symbol. The app has no business
 * knowing a vendor UUID, so a client sends `USDC` and the id is resolved here.
 */
export function resolveAssetId(assetId: string): string {
  const raw = assetId.trim()
  const usdc = process.env.FYSTACK_STELLAR_USDC_ASSET_ID?.trim()
  const xlm = process.env.FYSTACK_STELLAR_XLM_ASSET_ID?.trim()
  const symbol = raw.toUpperCase()
  if (symbol === 'USDC' && usdc !== undefined && usdc !== '') return usdc
  if (symbol === 'XLM' && xlm !== undefined && xlm !== '') return xlm
  return raw
}

export function assetSymbol(assetId: string): string {
  const usdc = process.env.FYSTACK_STELLAR_USDC_ASSET_ID?.trim()
  const xlm = process.env.FYSTACK_STELLAR_XLM_ASSET_ID?.trim()
  if (usdc !== undefined && usdc !== '' && assetId === usdc) return 'USDC'
  if (xlm !== undefined && xlm !== '' && assetId === xlm) return 'XLM'
  return assetId.toUpperCase()
}

export type PayoutOutcome = 'allowed' | 'approval_required' | 'refused'

export type PayoutLimit =
  | 'price'
  | 'asset'
  | 'ceiling_per_transaction'
  | 'ceiling_daily'
  | 'per_transaction'
  | 'daily'
  | 'hourly'

export interface PayoutDecision {
  outcome: PayoutOutcome
  /** Which rule produced this outcome, so a caller can route it. */
  limit: PayoutLimit | null
  /** Null when allowed, otherwise why, in words a person can act on. */
  reason: string | null
}

/**
 * The one place that decides what happens to a payout. Two kinds of breach, and
 * the difference matters:
 *
 * - A **ceiling** breach is refused. The vendor's rules are the outer wall, and
 *   an approval cannot move them, so offering an approval that is certain to be
 *   rejected at signing would be a lie.
 * - A **limit** breach is escalated. It is our dial, so the owner can raise the
 *   decision for one payout without touching the wall.
 */
export function decidePayout(input: {
  limits: AccountLimits
  ceiling: CeilingSpec
  symbol: string
  usd: number | null
  spentTodayUsd: number
  countLastHour: number
}): PayoutDecision {
  const { limits, ceiling, symbol, usd, spentTodayUsd, countLastHour } = input

  if (usd === null) {
    return {
      outcome: 'refused',
      limit: 'price',
      reason: 'this asset has no USD price, so it cannot be limited',
    }
  }
  if (!limits.assets.includes(symbol)) {
    return { outcome: 'refused', limit: 'asset', reason: `${symbol} may not leave this account` }
  }

  if (usd > ceiling.perTransactionUsd) {
    return {
      outcome: 'refused',
      limit: 'ceiling_per_transaction',
      reason:
        `payout is ${round2(usd)} USD, above the hard per-payout ceiling of ` +
        `${ceiling.perTransactionUsd} USD. Approval cannot raise the ceiling; the owner must ` +
        'ask for a higher ceiling, which the vendor approves.',
    }
  }
  if (spentTodayUsd + usd > ceiling.dailyUsd) {
    return {
      outcome: 'refused',
      limit: 'ceiling_daily',
      reason:
        `payout would take today to ${round2(spentTodayUsd + usd)} USD, above the hard daily ` +
        `ceiling of ${ceiling.dailyUsd} USD. Approval cannot raise the ceiling.`,
    }
  }

  if (usd > limits.perTransactionUsd) {
    return {
      outcome: 'approval_required',
      limit: 'per_transaction',
      reason: `payout is ${round2(usd)} USD, above the ${limits.perTransactionUsd} USD per-payout limit`,
    }
  }
  if (spentTodayUsd + usd > limits.dailyUsd) {
    return {
      outcome: 'approval_required',
      limit: 'daily',
      reason:
        `payout would take today to ${round2(spentTodayUsd + usd)} USD, above the ` +
        `${limits.dailyUsd} USD daily limit`,
    }
  }
  if (countLastHour + 1 > limits.hourlyCount) {
    return {
      outcome: 'approval_required',
      limit: 'hourly',
      reason: `this would be payout ${countLastHour + 1} in an hour, above the limit of ${limits.hourlyCount}`,
    }
  }

  return { outcome: 'allowed', limit: null, reason: null }
}
