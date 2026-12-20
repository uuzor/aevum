export type AccountErrorCode =
  | 'ACCOUNT_NOT_FOUND'
  | 'MEMBER_NOT_FOUND'
  | 'WALLET_NOT_FOUND'
  | 'FORBIDDEN'
  | 'INVALID_LIMITS'
  | 'LIMIT_EXCEEDED'
  | 'ASSET_NOT_ALLOWED'
  | 'UNPRICED_ASSET'
  | 'REQUEST_NOT_FOUND'
  | 'REQUEST_NOT_PENDING'
  | 'REQUEST_EXPIRED'
  | 'SELF_APPROVAL'

const STATUS: Record<AccountErrorCode, number> = {
  ACCOUNT_NOT_FOUND: 404,
  MEMBER_NOT_FOUND: 404,
  WALLET_NOT_FOUND: 404,
  FORBIDDEN: 403,
  INVALID_LIMITS: 400,
  // The product layer refused before the vendor was asked: this is our limit,
  // not the custody ceiling.
  LIMIT_EXCEEDED: 422,
  ASSET_NOT_ALLOWED: 422,
  UNPRICED_ASSET: 422,
  REQUEST_NOT_FOUND: 404,
  // Already approved, denied or expired: the caller is looking at a stale row.
  REQUEST_NOT_PENDING: 409,
  REQUEST_EXPIRED: 410,
  // The person who asked cannot also be the person who says yes.
  SELF_APPROVAL: 403,
}

export class AccountError extends Error {
  readonly code: AccountErrorCode
  readonly status: number

  constructor(code: AccountErrorCode, message: string) {
    super(message)
    this.name = 'AccountError'
    this.code = code
    this.status = STATUS[code]
  }
}
