export type WalletErrorCode =
  | 'WALLET_NOT_FOUND'
  | 'WITHDRAWAL_NOT_FOUND'
  | 'WALLET_PENDING'
  | 'INVALID_WALLET_TYPE'
  | 'INVALID_AMOUNT'
  | 'INVALID_RECIPIENT'
  | 'WITHDRAWAL_REJECTED'
  | 'UPSTREAM_UNAVAILABLE'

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
