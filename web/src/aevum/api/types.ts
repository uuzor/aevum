/**
 * The API's response shapes, transcribed from the server's own view types.
 *
 * Amounts are decimal **strings**, never numbers: `"23.8660669"`. They are
 * parsed with `lib/money` before any arithmetic. Timestamps are ISO strings.
 */
export interface NonceChallenge {
  address: string
  domain: string
  nonce: string
  issuedAt: string
  expiresAt: string
  /** Sign exactly this with SEP-53; anything else will not verify. */
  message: string
  purpose: string
}

export interface SessionGrant {
  token: string
  address: string
  sessionId: string
  expiresAt: string
}

export interface ProfileView {
  address: string
  username: string | null
  avatarUrl: string | null
  kind: 'human' | 'agent'
  createdAt: string
  updatedAt: string
}

export interface MeResponse {
  address: string
  profile: ProfileView
  session: { id: string; expiresAt: string }
}

export type WalletType = 'agent' | 'treasury' | string

export interface WalletView {
  id: string
  /** Null while the vendor is still creating it. */
  address: string | null
  chain: string
  label: string | null
  walletType: WalletType
  status: 'pending' | 'ready' | 'failed'
  createdAt: string
}

export interface WithdrawalView {
  id: string
  walletId: string
  status: string
  amount: string
  assetId: string
  assetSymbol: string | null
  recipientAddress: string
  autoApproved: boolean
  policyBypassed: boolean
  txHash: string | null
  errorReason: string | null
  createdAt: string
}

export interface RampUserView {
  id: string
  gaianUserId: string
  kycStatus: string
  kycApproved: boolean
  updatedAt: string
}

export interface RampPayout {
  country: string
  bankCode: string
  accountNumber: string
  beneficiaryName: string | null
}

export interface RampOrderView {
  id: string
  quoteId: string
  direction: 'on' | 'off'
  payout: RampPayout | null
  /** The vendor's numeric state. Render `statusLabel`, not this. */
  status: number
  statusLabel: string | null
  /** True once the order can no longer change; stop polling. */
  terminal: boolean
  fiatAmount: string
  fiatCurrency: string
  settlementAmount: string
  settlementCurrency: string
  depositAddress: string
  memo: string | null
  /** Unsigned envelope. Sign it, submit it, then verify the hash. */
  encodedTransaction: string
  expiresAt: string | null
  txHash: string | null
  createdAt: string
  updatedAt: string
}

export interface RampOrderPage {
  orders: RampOrderView[]
  /** Opaque. Pass it back verbatim; never parse it. */
  nextCursor: string | null
}

export interface SellQuoteView {
  quoteId: string
  direction: 'off'
  fiatAmount: string
  fiatCurrency: string
  settlementAmount: string
  settlementCurrency: string
  exchangeRate: string
  protocolFeeUsd: string
  minimumFeeUsd: string
  expiresAt: string
  payout: RampPayout
}

/** What the vendor decoded from the merchant code; every field is optional. */
export interface OnRampQrInfo {
  isValid?: boolean
  country?: string
  qrProvider?: string
  bankBin?: string
  accountNumber?: string
  beneficiaryName?: string
  detailedQrInfo?: { bankName?: string; recipientName?: string; content?: string | null }
}

/** The vendor's on-ramp quote passes through, so only the known fields are typed. */
export interface OnRampQuote {
  quoteId: string
  qrInfo?: OnRampQrInfo
  fiatAmount?: string
  fiatCurrency?: string
  settlementAmount?: string
  settlementCurrency?: string
  exchangeRate?: string
  expiresAt?: string
  [key: string]: unknown
}

export interface PaymentVerification {
  verified: boolean
  statusLabel: string
  message: string
  order: RampOrderView
}

/** A saved beneficiary account. The number comes back masked, never full. */
export interface SavedPayoutAccount {
  id: string
  country: string
  bankCode: string
  accountNumberMasked: string
  beneficiaryName: string | null
  isDefault: boolean
  createdAt: string
}

export interface PayoutAccountCheck {
  valid: boolean
  accountName: string | null
}

export interface HealthResponse {
  status: string
  database?: string
}

/* ---------- shared accounts ---------- */

/** Ranked on the server: viewer < spender < approver < owner. */
export type AccountRole = 'owner' | 'approver' | 'spender' | 'viewer'

export interface AccountLimits {
  perTransactionUsd: number
  dailyUsd: number
  hourlyCount: number
  assets: string[]
}

export interface AccountMember {
  id: string
  address: string
  role: AccountRole
}

export interface AccountWallet {
  walletId: string
  label: string | null
  address: string | null
  status: string
  reserveFunded: boolean
  /** The vendor's ceiling state: active, pending_approval or failed. */
  ceilingState: string | null
  ceilingEnforced: boolean
}

export interface AccountView {
  id: string
  name: string
  kind: 'household' | 'team'
  /** The caller's own role in this account. */
  role: AccountRole
  limits: AccountLimits
  members: AccountMember[]
  wallets: AccountWallet[]
  /** Dollars paid out in the last 24 hours, as a decimal string. */
  spentTodayUsd: string
  createdAt: string
}

export interface AccountSummary {
  id: string
  name: string
  kind: string
  createdAt: string
}

/** The ledger row as stored: snake_case, because it is read straight from Postgres. */
export interface AccountLedgerEntry {
  id: string
  account_id: string
  wallet_id: string | null
  kind: 'top_up' | 'payout' | 'reserve' | 'fee'
  amount: string
  asset: string
  amount_usd: string | null
  reference: string | null
  actor: string | null
  memo: string | null
  created_at: string
}

export type PayoutRequestState =
  | 'pending'
  | 'approved'
  | 'denied'
  | 'expired'
  | 'executed'
  | 'failed'

export interface PayoutRequestView {
  id: string
  accountId: string
  walletId: string
  requestedBy: string
  asset: string
  amount: string
  amountUsd: string
  recipientAddress: string
  memo: string | null
  state: PayoutRequestState
  /** Why it needed a person, then how it ended. */
  reason: string | null
  requiredApprovals: number
  approvals: string[]
  withdrawalId: string | null
  expiresAt: string
  createdAt: string
}

/** What a payout would do, without doing it. */
export interface PayoutPreview {
  outcome: 'allowed' | 'approval_required' | 'refused'
  limit: string | null
  reason: string | null
  symbol: string
  usd: number | null
  spentTodayUsd: number
  remainingTodayUsd: number
  limits: AccountLimits
  ceiling: AccountLimits
}

export type PayoutRequestOutcome =
  /** Under every limit: it was paid, and no request exists. */
  | { outcome: 'executed'; payout: { withdrawal: WithdrawalView; replayed: boolean }; request: null }
  /** Over a limit: it waits for the owner. */
  | { outcome: 'pending'; payout: null; request: PayoutRequestView }

/* ---------- agent cards ---------- */

export type CardState = 'pending' | 'active' | 'frozen' | 'revoked'
export type CardAgentState = 'pending' | 'active' | 'revoked'
export type CardChargeState = 'pending' | 'settled' | 'failed' | 'refused'

export interface CardNetwork {
  networkPassphrase: string
  rpcUrl: string
  accountWasmHash: string
  webauthnVerifier: string
  ed25519Verifier: string
  spendingLimitPolicy: string
}

export interface CardAgentView {
  id: string
  label: string
  address: string
  ruleId: number | null
  state: CardAgentState
  /** Major units, e.g. "3" for 3 XLM. */
  limit: string
  periodLedgers: number
  spent: string
  /** Read from the contract, so it can disagree with what we recorded. */
  onChain: { rulePresent: boolean; limit: string | null } | null
  createdAt: string
}

export interface CardChargeView {
  id: string
  agentId: string
  amount: string
  destination: string
  memo: string | null
  state: CardChargeState
  txHash: string | null
  refusalCode: string | null
  note: string | null
  createdAt: string
}

export interface CardView {
  id: string
  label: string
  state: CardState
  asset: { code: string; issuer: string | null; contract: string }
  smartAccount: string | null
  credentialId: string | null
  balance: string | null
  agents: CardAgentView[]
  createdAt: string
}

export interface CardDetailView extends CardView {
  charges: CardChargeView[]
}

/** What the passkey has to install on chain before the card can spend. */
export interface CardAgentGrant {
  ruleName: string
  contextContract: string
  ed25519Verifier: string
  spendingLimitPolicy: string
  signerKeyData: string
  limitStroops: string
  periodLedgers: number
}

export interface CardAgentIssue {
  agent: CardAgentView
  /** Shown once: the agent signs its own charges with this key. */
  secret: string
  grant: CardAgentGrant
}
