/**
 * The interest model the Stellar lending venues actually run.
 *
 * Blend v2 and its forks (Precept, the Etherfuse pool) share one curve, and the
 * only honest way to quote them is to reproduce it: `get_reserve` hands back
 * indices and a rate curve, not a rate. This module is that reproduction, kept
 * pure so it can be checked against a captured reserve without a network.
 *
 * Source of truth: blend-contracts-v2/pool/src/pool/interest.rs. Two things in
 * it are easy to get wrong, and both are load-bearing:
 *
 * 1. `config.util` is a *target* utilisation, not the current one. Reading it as
 *    current utilisation overstates every rate by orders of magnitude — a pool
 *    0.002% utilised with an 80% target looks like it pays 0.7% until the real
 *    figure is computed.
 * 2. Suppliers receive `borrowRate × utilisation × (1 − backstopRate)`. Interest
 *    only exists where there is debt, so a pool with $11M supplied and $21k
 *    borrowed pays nothing however steep its curve is.
 *
 * Fixed-point values are 7 decimals unless the name says otherwise; rates are
 * annual.
 */

export const SCALE_7 = 10_000_000n
export const SCALE_12 = 1_000_000_000_000n

/** The curve's hard-coded kink: above 95% utilisation, rates go vertical. */
const UTIL_BREAK = 9_500_000n
const UTIL_TOP = 500_000n

export interface ReserveConfig {
  /** Utilisation the first two segments aim at, 7dp. Named `util` on chain. */
  targetUtil: bigint
  rBase: bigint
  rOne: bigint
  rTwo: bigint
  rThree: bigint
}

export interface ReserveData {
  /** bToken supply, and the index that turns it into underlying. */
  bSupply: bigint
  bRate: bigint
  dSupply: bigint
  dRate: bigint
  /** Interest-rate modifier, 7dp; the backstop auction pushes it around. */
  irMod: bigint
}

const ceilDiv = (a: bigint, b: bigint): bigint => (b === 0n ? 0n : (a + b - 1n) / b)
const mulCeil7 = (a: bigint, b: bigint): bigint => ceilDiv(a * b, SCALE_7)

/** Underlying token units behind the indices, in the asset's own decimals. */
export function totals(data: ReserveData): { supplied: bigint; borrowed: bigint } {
  return {
    supplied: ceilDiv(data.bSupply * data.bRate, SCALE_12),
    borrowed: ceilDiv(data.dSupply * data.dRate, SCALE_12),
  }
}

/** Current utilisation, 7dp, capped at 100% — the same cap the pool applies. */
export function utilisation(data: ReserveData): bigint {
  const { supplied, borrowed } = totals(data)
  if (borrowed === 0n || supplied === 0n) return 0n
  if (borrowed >= supplied) return SCALE_7
  return ceilDiv(borrowed * SCALE_7, supplied)
}

/**
 * The rate borrowers pay, annual, 7dp.
 *
 * Three segments: linear to the target, linear to the 95% kink, then steep. The
 * modifier scales the first two but not the third, which is why the top segment
 * adds its own `irMod`-weighted intersection instead of multiplying.
 */
export function borrowApr(config: ReserveConfig, data: ReserveData): bigint {
  const util = utilisation(data)
  const target = config.targetUtil

  let rate: bigint
  if (util <= target) {
    rate = mulCeil7(ceilDiv(util * SCALE_7, target), config.rOne) + config.rBase
  } else if (util <= UTIL_BREAK) {
    rate =
      mulCeil7(ceilDiv((util - target) * SCALE_7, UTIL_BREAK - target), config.rTwo) +
      config.rOne +
      config.rBase
  } else {
    return (
      mulCeil7(ceilDiv((util - UTIL_BREAK) * SCALE_7, UTIL_TOP), config.rThree) +
      ceilDiv(data.irMod * (config.rTwo + config.rOne + config.rBase), SCALE_7)
    )
  }

  return ceilDiv(rate * data.irMod, SCALE_7)
}

/**
 * What a supplier earns, annual, 7dp: the borrow rate times utilisation, less
 * the backstop's cut. Zero when nobody is borrowing, which is the case on every
 * Stellar USDC pool at the time of writing.
 */
export function supplyApr(
  config: ReserveConfig,
  data: ReserveData,
  backstopRate: bigint = 0n,
): bigint {
  const earned = ceilDiv(borrowApr(config, data) * utilisation(data), SCALE_7)
  return ceilDiv(earned * (SCALE_7 - backstopRate), SCALE_7)
}

/**
 * Compounded annual yield from a simple annual rate. The indices compound on
 * every accrual, so the effective figure is `e^apr − 1`, not the apr itself.
 */
export function aprToApy(apr7: bigint): number {
  return Math.expm1(Number(apr7) / 1e7)
}

/** Basis points from a 7dp fraction, for policy thresholds. */
export function toBps(rate7: bigint): number {
  return Number(rate7) / 1000
}
