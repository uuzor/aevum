// Proves the yield engine twice: the rate math against vectors computed by
// hand, and the venues against the chains they claim to live on.
//
// The math half matters because a wrong supply rate is invisible — it looks like
// a number. The live half matters because half the "yield on Stellar" list does
// not answer: DeFindex's vaults are uninitialised, the testnet Blend pool has a
// config and no reserves, and a Curve id in circulation fails its checksum. This
// script reports what each one actually said.
//
// Run: node --import ./scripts/ts-resolve.mjs scripts/yield_smoke.ts
import {
  aprToApy,
  borrowApr,
  supplyApr,
  toBps,
  utilisation,
  type ReserveConfig,
  type ReserveData,
} from '../web/src/aevum/yield/rate.ts'
import { freeLiquidity, type VenueQuote } from '../web/src/aevum/yield/types.ts'
import { isRoutable, riskLabels, worstLevel } from '../web/src/aevum/yield/risk.ts'
import { planRebalance } from '../web/src/aevum/yield/router.ts'
import { quoteAll, VENUES } from '../web/src/aevum/yield/venues.ts'

let failures = 0
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures += 1
}

const usd = (stroops: bigint): string => (Number(stroops) / 1e7).toFixed(2)

// A reserve built to exercise one branch each: 50% utilised against an 80%
// target, then pushed over the 95% kink.
const curve: ReserveConfig = {
  targetUtil: 8_000_000n,
  rBase: 300_000n,
  rOne: 400_000n,
  rTwo: 1_200_000n,
  rThree: 50_000_000n,
}
const half: ReserveData = {
  bSupply: 100_000_000_000_000n,
  bRate: 1_000_000_000_000n,
  dSupply: 50_000_000_000_000n,
  dRate: 1_000_000_000_000n,
  irMod: 10_000_000n,
}

console.log('\nrate model')
check('utilisation is borrowed over supplied', utilisation(half) === 5_000_000n, `${toBps(utilisation(half))} bps`)
check('borrow rate on the first segment', borrowApr(curve, half) === 550_000n, `${toBps(borrowApr(curve, half)).toFixed(0)} bps`)
check(
  'supply rate is borrow × utilisation × (1 − backstop)',
  supplyApr(curve, half, 2_000_000n) === 220_000n,
  `${toBps(supplyApr(curve, half, 2_000_000n)).toFixed(0)} bps`,
)
check('no backstop, no cut', supplyApr(curve, half, 0n) === 275_000n)

const kinked: ReserveData = { ...half, dSupply: 97_500_000_000_000n }
check('past 95% utilisation the rate goes vertical', borrowApr(curve, kinked) === 26_900_000n, `${toBps(borrowApr(curve, kinked)).toFixed(0)} bps`)

const empty: ReserveData = { ...half, dSupply: 0n }
check('no borrowers means no yield, whatever the curve says', supplyApr(curve, empty) === 0n)

check('apr to apy compounds', Math.abs(aprToApy(1_000_000n) - 0.1051709) < 1e-6, `${(aprToApy(1_000_000n) * 100).toFixed(4)}%`)

// A quote built by hand, so the router can be checked without a network.
const quote = (id: string, apr: bigint, util: bigint, supplied: bigint): VenueQuote => ({
  venue: {
    id,
    label: id,
    protocol: 'test',
    network: 'mainnet',
    kind: 'lending',
    contract: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    asset: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    source: 'vector',
  },
  available: true,
  supplyApr: apr,
  borrowApr: apr,
  apy: aprToApy(apr),
  utilisation: util,
  supplied,
  borrowed: (supplied * util) / 10_000_000n,
  backstopRate: 0n,
  readAt: 0,
})

const balance = 1_000_0000000n // 1,000 USDC
console.log('\nrouter')
{
  const plan = planRebalance({
    balance,
    positions: [],
    quotes: [quote('a', 500_000n, 1_000_000n, 10n ** 15n), quote('b', 100_000n, 1_000_000n, 10n ** 15n)],
  })
  check(
    'fills the best venue to its cap, then the next',
    plan.targets.length === 2 &&
      plan.targets[0]?.amount === 600_0000000n &&
      plan.targets[1]?.amount === 400_0000000n,
    plan.targets.map((target) => `${target.venueId}:${usd(target.amount)}`).join(' '),
  )
  check('moves come from idle when nothing is placed', plan.moves.every((move) => move.from === 'idle'))
}
{
  const plan = planRebalance({
    balance,
    positions: [],
    quotes: [quote('illiquid', 900_000n, 9_600_000n, 10n ** 15n)],
  })
  check('a venue lent out past the ceiling is refused', plan.moves.length === 0 && plan.skipped[0]?.venueId === 'illiquid', plan.skipped[0]?.why)
}
{
  const plan = planRebalance({ balance, positions: [], quotes: [quote('dead', 0n, 0n, 10n ** 15n)] })
  check('a venue paying nothing is refused', plan.moves.length === 0 && (plan.skipped[0]?.why.includes('pays nothing') ?? false), plan.skipped[0]?.why)
}
{
  const plan = planRebalance({
    balance,
    positions: [{ venueId: 'a', amount: 600_0000000n }, { venueId: 'b', amount: 400_0000000n }],
    quotes: [quote('a', 500_000n, 1_000_000n, 10n ** 15n), quote('b', 100_000n, 1_000_000n, 10n ** 15n)],
  })
  check('no move when the balance is already placed', plan.moves.length === 0, plan.notes.join('; '))
}
{
  const plan = planRebalance({
    balance,
    positions: [{ venueId: 'b', amount: balance }],
    quotes: [quote('a', 520_000n, 1_000_000n, 10n ** 15n), quote('b', 500_000n, 1_000_000n, 10n ** 15n)],
  })
  check('a 20 bps edge is not worth the fee', plan.moves.length === 0, plan.notes.find((note) => note.includes('bps')) ?? '')
}
{
  const plan = planRebalance({ balance, positions: [], quotes: [quote('a', 500_000n, 1_000_000n, 10n ** 15n)], policy: { keepLiquid: 300_0000000n } })
  check(
    'the payout buffer stays liquid',
    plan.targets[0]?.amount === 420_0000000n,
    `${usd(plan.targets[0]?.amount ?? 0n)} of ${usd(balance)}`,
  )
}
check('routability needs a rate and an exit', !isRoutable(quote('x', 0n, 0n, 10n ** 15n)) && isRoutable(quote('y', 500_000n, 1_000_000n, 10n ** 15n)))

console.log('\nlive venues')
const quotes = await quoteAll(VENUES)
for (const entry of quotes) {
  const where = `${entry.venue.label} (${entry.venue.network})`
  if (!entry.available) {
    console.log(`  ${where}: unavailable — ${entry.unavailableReason}`)
    continue
  }
  const labels = riskLabels(entry)
  console.log(
    `  ${where}: apy ${(entry.apy * 100).toFixed(4)}% (${toBps(entry.supplyApr).toFixed(0)} bps)  ` +
      `util ${(toBps(entry.utilisation) / 100).toFixed(4)}%  supplied ${usd(entry.supplied)}  ` +
      `free ${usd(freeLiquidity(entry))}  [${worstLevel(labels)}]`,
  )
  for (const label of labels) console.log(`      ${label.level}: ${label.fact} → ${label.consequence}`)
}
check('at least one venue answered', quotes.some((entry) => entry.available), `${quotes.filter((entry) => entry.available).length}/${quotes.length}`)

const plan = planRebalance({ balance, positions: [], quotes })
console.log('\nplan for 1,000 USDC')
console.log(`  targets ${plan.targets.length === 0 ? 'none' : plan.targets.map((target) => `${target.venueId} ${usd(target.amount)}`).join(', ')}`)
for (const move of plan.moves) console.log(`  move ${usd(move.amount)} ${move.from} → ${move.to} (${move.reason})`)
for (const note of plan.notes) console.log(`  note ${note}`)
for (const entry of plan.skipped) console.log(`  skip ${entry.venueId}: ${entry.why}`)

console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) failed`)
process.exitCode = failures === 0 ? 0 : 1
