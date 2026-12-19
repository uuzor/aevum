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
