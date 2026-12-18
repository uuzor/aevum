import type { Network } from '../network.ts'

/**
 * Row shapes as they come back from `pg`. NUMERIC is returned as a string on
 * purpose — parsing money into a JS number would lose precision before it ever
 * reaches the ledger.
 */
export interface ProfileRow {
  address: string
  username: string | null
  avatar_url: string | null
  kind: 'human' | 'agent'
  created_at: Date
  updated_at: Date
}

export interface WalletRow {
  id: string
  owner_address: string
  /** Null until Fystack confirms creation. */
  fystack_wallet_id: string | null
  /** Null while the wallet is pending: the address does not exist on-chain yet. */
  address: string | null
  chain: string
  network: Network
  label: string | null
  wallet_type: 'mpc' | 'hd_mpc' | 'standard'
  status: 'pending' | 'ready' | 'failed'
  reference_id: string
  request_hash: string
  created_at: Date
  updated_at: Date
}

export interface RampUserRow {
  id: string
  owner_address: string
  gaian_user_id: string
  network: Network
  kyc_status: string
  created_at: Date
  updated_at: Date
}

export type RampDirection = 'on' | 'off'

/** Where an off-ramp pays out; null on an on-ramp quote or order. */
export interface RampPayout {
  country: string
  bankCode: string
  accountNumber: string
  beneficiaryName: string | null
}

/**
 * A saved beneficiary account. The full number stays here; every read route
 * masks it, because a browser fingerprint of a bank account is a liability the
 * user did not ask for.
 */
export interface PayoutAccountRow {
  id: string
  owner_address: string
  country: string
  bank_code: string
  account_number: string
  beneficiary_name: string | null
  is_default: boolean
  created_at: Date
  updated_at: Date
}

export interface RampQuoteRow {
  id: string
  owner_address: string
  quote_id: string
  network: Network
  direction: RampDirection
  payout_country: string | null
  payout_bank_code: string | null
  payout_account_number: string | null
  payout_beneficiary_name: string | null
  fiat_amount: string
  fiat_currency: string
  settlement_amount: string
  settlement_currency: string
  exchange_rate: string
  expires_at: Date
  created_at: Date
}

export interface RampOrderRow {
  id: string
  owner_address: string
  gaian_order_id: string
  network: Network
  quote_id: string
  direction: RampDirection
  payout_country: string | null
  payout_bank_code: string | null
  payout_account_number: string | null
  payout_beneficiary_name: string | null
  status: string
  status_label: string | null
  fiat_amount: string
  fiat_currency: string
  settlement_amount: string
  settlement_currency: string
  deposit_address: string
  memo: string | null
  encoded_transaction: string | null
  expires_at: Date | null
  tx_hash: string | null
  reference_id: string
  request_hash: string
  created_at: Date
  updated_at: Date
}

export interface WithdrawalRow {
  id: string
  owner_address: string
  wallet_id: string
  network: Network
  /** Null until the provider accepts the withdrawal. */
  fystack_id: string | null
  status: string
  amount: string
  asset_id: string
  asset_symbol: string | null
  recipient_address: string
  auto_approved: boolean
  policy_bypassed: boolean
  tx_hash: string | null
  error_reason: string | null
  reference_id: string
  request_hash: string
  created_at: Date
  updated_at: Date
}

export interface SessionRow {
  id: string
  address: string
  created_at: Date
  network: Network
  expires_at: Date
  revoked_at: Date | null
}

export interface AuthNonceRow {
  address: string
  nonce: string
  network: Network
  expires_at: Date
  message: string
  purpose: string
}

export interface ProviderEventRow {
  id: string
  provider: 'fystack' | 'gaian'
  event_id: string
  event_type: string
  payload: unknown
  received_at: Date
  processed_at: Date | null
}
