export type AccountErrorCode =
  | 'ACCOUNT_NOT_FOUND'
  | 'MEMBER_NOT_FOUND'
  | 'WALLET_NOT_FOUND'
  | 'FORBIDDEN'
  | 'INVALID_LIMITS'
  | 'LIMIT_EXCEEDED'
  | 'ASSET_NOT_ALLOWED'
  | 'UNPRICED_ASSET'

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
