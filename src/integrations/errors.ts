export type IntegrationName = 'fystack' | 'gaian'

export interface IntegrationErrorInit {
  integration: IntegrationName
  /** Provider error code when it has one, otherwise the HTTP status as a string. */
  code: string
  httpStatus: number
  message: string
  details?: unknown
}

/**
 * One error type for every provider failure, so callers never branch on
 * vendor-specific error shapes. `fystack` reports numeric codes (`2408`,
 * `2414`) and `gaian` reports string codes (`FORBIDDEN`, `NOT_FOUND`); both
 * land here unchanged in `code`.
 */
export class IntegrationError extends Error {
  readonly integration: IntegrationName
  readonly code: string
  readonly httpStatus: number
  readonly details: unknown

  constructor(init: IntegrationErrorInit) {
    super(init.message)
    this.name = 'IntegrationError'
    this.integration = init.integration
    this.code = init.code
    this.httpStatus = init.httpStatus
    this.details = init.details
  }

  /** Only transport-level failures are safe to retry. A 4xx is a decision, not a glitch. */
  get retryable(): boolean {
    return this.httpStatus === 429 || this.httpStatus >= 500
  }
}

export function isIntegrationError(value: unknown): value is IntegrationError {
  return value instanceof IntegrationError
}

export function isProviderCode(
  error: unknown,
  integration: IntegrationName,
  code: string,
): boolean {
  return isIntegrationError(error) && error.integration === integration && error.code === code
}
