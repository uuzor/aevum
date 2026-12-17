import { StrKey } from '@stellar/stellar-sdk'

export type WithdrawalStatus = 'PENDING_APPROVAL' | 'PROCESSING' | 'SUCCESS' | 'FAILED'

export const WALLET_TYPES = ['mpc', 'hd_mpc', 'standard'] as const
export type WalletType = (typeof WALLET_TYPES)[number]

/** States that still move on their own, so a read is worth refreshing. */
export const INFLIGHT_WITHDRAWAL_STATUSES: readonly string[] = [
  'SUBMITTING',
  'PENDING_APPROVAL',
  'PROCESSING',
]

const AMOUNT_PATTERN = /^\d+(\.\d{1,18})?$/

/**
 * Fystack reports `PENDING_APPROVAL` even for withdrawals it let through, so
 * the two approval booleans are the signal and `status` is only a fallback.
 */
export function normalizeWithdrawalStatus(vendorStatus: string): WithdrawalStatus {
  switch (vendorStatus.toUpperCase()) {
    case 'SUCCESS':
      return 'SUCCESS'
    case 'FAILED':
    case 'CANCELLED':
      return 'FAILED'
    case 'PENDING_APPROVAL':
      return 'PENDING_APPROVAL'
    case 'APPROVED':
    case 'EXECUTED':
      return 'PROCESSING'
    default:
      // Unknown states stay in flight rather than being declared final.
      return 'PROCESSING'
  }
}

export function parseAmount(raw: string): string {
  const value = raw.trim()
  if (!AMOUNT_PATTERN.test(value)) throw new Error('amount must be a positive decimal string')
  if (Number(value) <= 0) throw new Error('amount must be greater than zero')
  return value
}

export function isStellarAddress(address: string): boolean {
  try {
    return StrKey.isValidEd25519PublicKey(address) || StrKey.isValidContract(address)
  } catch {
    return false
  }
}
