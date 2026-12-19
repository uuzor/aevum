/**
 * Postgres returns `NUMERIC` as text with its declared scale, so a
 * `NUMERIC(38, 18)` column reads back as `0.010000000000000000`. Every amount
 * this API returns goes through here, because a client comparing that string to
 * `0.01` would be wrong.
 */
export function trimTrailingZeros(amount: string): string {
  if (!amount.includes('.')) return amount
  const trimmed = amount.replace(/0+$/, '').replace(/\.$/, '')
  return trimmed === '' || trimmed === '-' ? '0' : trimmed
}
