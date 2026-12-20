export type WalletErrorCode =
  | 'WALLET_NOT_FOUND'
  | 'WITHDRAWAL_NOT_FOUND'
  | 'WALLET_PENDING'
  | 'INVALID_WALLET_TYPE'
  | 'INVALID_AMOUNT'
  | 'INVALID_RECIPIENT'
  | 'WITHDRAWAL_REJECTED'
  | 'UPSTREAM_UNAVAILABLE'
  | 'CEILING_UNAVAILABLE'
  | 'FUNDER_UNAVAILABLE'
  | 'INSUFFICIENT_BALANCE'
  | 'COSIGNER_REQUIRED'
  | 'WALLET_LIMIT_REACHED'

const STATUS: Record<WalletErrorCode, number> = {
  WALLET_NOT_FOUND: 404,
  WITHDRAWAL_NOT_FOUND: 404,
  WALLET_PENDING: 409,
  INVALID_WALLET_TYPE: 400,
  INVALID_AMOUNT: 400,
  INVALID_RECIPIENT: 400,
  // The vendor understood the request and refused it (dust guard, no balance).
  WITHDRAWAL_REJECTED: 400,
  UPSTREAM_UNAVAILABLE: 502,
  // The vendor cannot be driven from code: a dashboard-only step is missing.
  CEILING_UNAVAILABLE: 503,
  FUNDER_UNAVAILABLE: 503,
  INSUFFICIENT_BALANCE: 409,
  // Both are workspace configuration, not bad requests: say so, with the remedy.
  COSIGNER_REQUIRED: 409,
  WALLET_LIMIT_REACHED: 409,
}

export class WalletError extends Error {
  readonly code: WalletErrorCode
  readonly status: number

  constructor(code: WalletErrorCode, message: string) {
    super(message)
    this.name = 'WalletError'
    this.code = code
    this.status = STATUS[code]
  }
}
