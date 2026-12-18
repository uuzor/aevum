/**
 * How long a vendor quote is still good for.
 *
 * Gaian's quote carries `expiresAt` and its shape has changed between sandbox
 * builds — ISO text, epoch seconds, epoch milliseconds — so all three are read
 * here rather than assuming the one that happened to be documented. A value
 * that cannot be read returns `null`, and the screen says so instead of
 * inventing a countdown.
 */
const MAX_EPOCH_MS_DIGITS = 14

export function secondsUntil(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null

  const text = String(value).trim()
  const numeric = Number(text)
  const looksLikeEpoch = Number.isFinite(numeric) && !text.includes('-') && text.length <= MAX_EPOCH_MS_DIGITS

  let at: number
  if (looksLikeEpoch) {
    at = numeric > 1e12 ? numeric : numeric * 1000
  } else {
    at = Date.parse(text)
  }

  if (!Number.isFinite(at)) return null
  return Math.max(0, Math.round((at - Date.now()) / 1000))
}
