/**
 * Money is never a `number` here.
 *
 * Stellar assets carry seven decimals, and 0.1 + 0.2 already misses at
 * seventeen significant digits — long before a cent. Amounts cross this module
 * as integer base units (stroops) in `bigint`, and only become text for display.
 */
export const DECIMALS = 7

const DECIMALS_BI = BigInt(DECIMALS)
const SCALE = 10n ** DECIMALS_BI

export class MoneyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MoneyError'
  }
}

/** `"12.3456789"` → `123456789n`. Rejects exponents, signs, and excess decimals. */
export function parseAmount(value: string): bigint {
  const text = value.trim()
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text)
  if (match === null) throw new MoneyError(`not a positive decimal amount: ${value}`)

  const whole = match[1] ?? '0'
  const fraction = match[2] ?? ''
  if (fraction.length > DECIMALS) {
    throw new MoneyError(`${value} has more than ${DECIMALS} decimal places`)
  }
  return BigInt(whole) * SCALE + BigInt(fraction.padEnd(DECIMALS, '0'))
}

/** `123456789n` → `"12.3456789"`, trailing zeros trimmed to a minimum of two. */
export function formatAmount(stroops: bigint, minimumFractionDigits = 2): string {
  const negative = stroops < 0n
  const absolute = negative ? -stroops : stroops
  const whole = absolute / SCALE
  const fraction = (absolute % SCALE).toString().padStart(DECIMALS, '0')

  const trimmed = fraction.replace(/0+$/, '')
  const digits = trimmed.length < minimumFractionDigits
    ? fraction.slice(0, minimumFractionDigits)
    : trimmed

  return `${negative ? '-' : ''}${whole.toLocaleString('en-US')}${digits === '' ? '' : `.${digits}`}`
}

/**
 * Machine form: no grouping separators, fixed seven decimals. This is what goes
 * into an XDR or a JSON body — `formatAmount` groups thousands for display and
 * would produce `"1,234.0000000"`, which no Stellar amount parser accepts.
 */
export function toDecimalString(stroops: bigint): string {
  const negative = stroops < 0n
  const absolute = negative ? -stroops : stroops
  const whole = absolute / SCALE
  const fraction = (absolute % SCALE).toString().padStart(DECIMALS, '0')
  return `${negative ? '-' : ''}${whole}.${fraction}`
}

/** Display form for a string amount from the API, which is decimal text. */
export function formatApiAmount(value: string, minimumFractionDigits = 2): string {
  return formatAmount(parseAmount(value), minimumFractionDigits)
}

export function addAmounts(a: bigint, b: bigint): bigint {
  return a + b
}

export function subtractAmounts(a: bigint, b: bigint): bigint {
  return a - b
}

export function compareAmounts(a: bigint, b: bigint): -1 | 0 | 1 {
  return a === b ? 0 : a < b ? -1 : 1
}

/** Applies a basis-point slippage floor the way the DEX does: round down. */
export function applySlippage(stroops: bigint, bps: number): bigint {
  if (!Number.isInteger(bps) || bps < 0 || bps > 10_000) throw new MoneyError(`bad slippage: ${bps}`)
  return (stroops * BigInt(10_000 - bps)) / 10_000n
}
