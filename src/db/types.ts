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
  /** Null until we pay the Stellar base reserve; the account cannot hold USDC before it. */
  reserve_funded_at: Date | null
  reserve_xlm: string | null
  funding_tx_hash: string | null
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

export interface WalletCeilingRow {
  wallet_id: string
  policy_id: string | null
  policy_name: string
  approval_request_id: string | null
  state: 'requested' | 'pending_approval' | 'active' | 'failed'
  per_transaction_usd: string
  daily_usd: string
  hourly_count: number
  assets: string[]
  auto_approve_key_id: string | null
  last_error: string | null
  last_checked_at: Date | null
  created_at: Date
  updated_at: Date
}

export interface AccountRow {
  id: string
  owner_address: string
  name: string
  kind: 'household' | 'team'
  created_at: Date
  updated_at: Date
}

export interface AccountMemberRow {
  id: string
  account_id: string
  member_address: string
  role: 'owner' | 'approver' | 'spender' | 'viewer'
  created_at: Date
}

export interface AccountLimitsRow {
  account_id: string
  per_transaction_usd: string
  daily_usd: string
  hourly_count: number
  assets: string[]
  updated_at: Date
}

export interface AccountWalletRow {
  id: string
  account_id: string
  wallet_id: string
  label: string | null
  created_at: Date
}

export interface AccountLedgerRow {
  id: string
  account_id: string
  wallet_id: string | null
  kind: 'top_up' | 'payout' | 'reserve' | 'fee'
  amount: string
  asset: string
  reference: string | null
  actor: string | null
  memo: string | null
  created_at: Date
}

export interface AgentKeyRow {
  id: string
  account_id: string
  fystack_key_id: string
  label: string
  wallet_id: string | null
  per_transaction_usd: string
  daily_usd: string
  assets: string[]
  policy_id: string | null
  policy_name: string
  state: 'requested' | 'pending_approval' | 'active' | 'failed'
  last_error: string | null
  created_at: Date
  updated_at: Date
}

export type PayoutRequestState = 'pending' | 'approved' | 'denied' | 'expired' | 'executed' | 'failed'

export interface PayoutRequestRow {
  id: string
  account_id: string
  wallet_id: string
  requested_by: string
  asset_id: string
  asset_symbol: string
  amount: string
  amount_usd: string
  recipient_address: string
  memo: string | null
  network: string
  idempotency_key: string
  state: PayoutRequestState
  required_approvals: number
  decided_by: string | null
  decided_at: Date | null
  reason: string | null
  withdrawal_id: string | null
  expires_at: Date
  created_at: Date
  updated_at: Date
}

export type AgentCardState = 'pending' | 'active' | 'frozen' | 'revoked'

/**
 * A card is a smart account; the agents are context rules on it.
 *
 * `smart_account` is null only between the moment the row is created and the
 * moment the browser finishes deploying the contract, which is the one window
 * where a card exists but cannot hold anything.
 */
export interface AgentCardRow {
  id: string
  account_id: string
  owner_address: string
  label: string
  smart_account: string | null
  credential_id: string | null
  account_wasm_hash: string | null
  asset_code: string
  asset_issuer: string | null
  asset_contract: string
  state: AgentCardState
  last_error: string | null
  created_at: Date
  updated_at: Date
}

export type CardAgentState = 'pending' | 'active' | 'revoked'

export interface CardAgentRow {
  id: string
  card_id: string
  label: string
  address: string
  public_key: string
  key_hash: string
  sealed_secret: string | null
  rule_id: number | null
  limit_amount: string
  period_ledgers: number
  policy_address: string
  state: CardAgentState
  created_at: Date
  updated_at: Date
}

export type CardChargeState = 'pending' | 'settled' | 'failed' | 'refused'

export interface CardChargeRow {
  id: string
  card_id: string
  agent_id: string
  idempotency_key: string
  amount: string
  destination: string
  memo: string | null
  tx_hash: string | null
  state: CardChargeState
  refusal_code: string | null
  note: string | null
  created_at: Date
}
