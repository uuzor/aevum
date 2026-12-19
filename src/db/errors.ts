import { createHash } from 'node:crypto'

/**
 * Same `Idempotency-Key`, different body. Returning the original record here
 * would silently apply the wrong request, so this must surface as a 409.
 */
export class IdempotencyConflictError extends Error {
  readonly referenceId: string

  constructor(referenceId: string) {
    super(`idempotency key reused with a different payload: ${referenceId}`)
    this.name = 'IdempotencyConflictError'
    this.referenceId = referenceId
  }
}

/** Stable fingerprint of a request body, so key reuse is detectable. */
export function hashRequest(payload: unknown): string {
  return createHash('sha256').update(stableStringify(payload)).digest('hex')
}

/** Key order must not change the hash, or a client resending JSON would 409. */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`

  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))

  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(',')}}`
}

interface PgError {
  code?: string
  constraint?: string
  detail?: string
}

function asPgError(error: unknown): PgError | null {
  return typeof error === 'object' && error !== null ? (error as PgError) : null
}

export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  const pgError = asPgError(error)
  if (pgError?.code !== '23505') return false
  return constraint === undefined || pgError.constraint === constraint
}

export function isCheckViolation(error: unknown, constraint?: string): boolean {
  const pgError = asPgError(error)
  if (pgError?.code !== '23514') return false
  return constraint === undefined || pgError.constraint === constraint
}

export function isForeignKeyViolation(error: unknown, constraint?: string): boolean {
  const pgError = asPgError(error)
  if (pgError?.code !== '23503') return false
  return constraint === undefined || pgError.constraint === constraint
}
