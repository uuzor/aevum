import { AppError } from './errors.ts'

const KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/

/**
 * Required on every mutating route. Without one, a client that retries a
 * timeout provisions a second wallet or sends a second payout.
 */
export function requireIdempotencyKey(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header

  if (raw === undefined || raw.trim() === '') {
    throw new AppError(400, 'VALIDATION_FAILED', 'Idempotency-Key header is required', {
      field: 'Idempotency-Key',
    })
  }

  const key = raw.trim()
  if (!KEY_PATTERN.test(key)) {
    throw new AppError(
      400,
      'VALIDATION_FAILED',
      'Idempotency-Key must be 8-128 characters of A-Z a-z 0-9 . _ : -',
      { field: 'Idempotency-Key' },
    )
  }
  return key
}
