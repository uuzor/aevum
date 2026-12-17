export type AuthErrorCode =
  | 'INVALID_ADDRESS'
  | 'NONCE_NOT_FOUND'
  | 'NONCE_EXPIRED'
  | 'INVALID_SIGNATURE'
  | 'SESSION_NOT_LIVE'
  | 'TOKEN_INVALID'
  | 'TOKEN_EXPIRED'
  | 'RATE_LIMITED'

const STATUS: Record<AuthErrorCode, number> = {
  INVALID_ADDRESS: 400,
  NONCE_NOT_FOUND: 401,
  NONCE_EXPIRED: 401,
  INVALID_SIGNATURE: 401,
  SESSION_NOT_LIVE: 401,
  TOKEN_INVALID: 401,
  TOKEN_EXPIRED: 401,
  RATE_LIMITED: 429,
}

export class AuthError extends Error {
  readonly code: AuthErrorCode
  readonly status: number

  constructor(code: AuthErrorCode, message: string) {
    super(message)
    this.name = 'AuthError'
    this.code = code
    this.status = STATUS[code]
  }
}
