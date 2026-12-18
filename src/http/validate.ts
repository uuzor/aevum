import { ValidationError } from './errors.ts'

export function asObject(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ValidationError('body', 'request body must be a JSON object')
  }
  return body as Record<string, unknown>
}

export function requiredString(
  source: Record<string, unknown>,
  field: string,
  maxLength = 256,
): string {
  const value = source[field]
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ValidationError(field, `${field} is required`)
  }
  if (value.length > maxLength) {
    throw new ValidationError(field, `${field} must be at most ${maxLength} characters`)
  }
  return value.trim()
}

/** An optional string field: absent and empty both mean "not provided". */
export function optionalString(
  body: Record<string, unknown>,
  field: string,
  maxLength: number,
): string | undefined {
  const value = body[field]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new ValidationError(field, `${field} must be a string`)
  const trimmed = value.trim()
  if (trimmed === '') return undefined
  if (trimmed.length > maxLength) throw new ValidationError(field, `${field} is too long`)
  return trimmed
}
