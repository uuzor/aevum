/**
 * The public surface of the client layer.
 *
 * Screens import from here and from nothing deeper: `@/aevum`. Keeping one
 * barrel means a module can be reorganised without touching every page.
 */
export { api, ApiClient, ApiError, UnauthorizedError, newIdempotencyKey } from './api'
export type * from './api/types'
export { env } from './env'
export * from './money'
export * from './format'
export { sessionStore } from './session'
export type { Session } from './session'

export * from './stellar/account'
export * from './stellar/agents'
export * from './stellar/build'
export * from './stellar/cavos'
export * from './stellar/execute'
export * from './stellar/fees'
export * from './stellar/history'
export * from './stellar/horizon'
export * from './stellar/market'
export * from './stellar/payments'
export * from './stellar/request'
export * from './stellar/swap'
export * from './stellar/wallet'
export * from './stellar/auth'

export { WalletProvider, useWallet } from './wallet/provider'
export type { WalletContextValue, WalletStatus } from './wallet/provider'

export * from './queries/keys'
export { useSession } from './queries/useSession'
export { useAccount, useFeeStats, useLatestLedger, usePaymentHistory } from './queries/useChain'
export { useAddTrustline, useExecuteSwap, useSendPayment, useSwapQuote } from './queries/usePayments'
export type { Signer } from './queries/usePayments'
export { useCancelOffer, useOffers, useOrderBook, usePlaceOffer } from './queries/useMarket'
export { useCreateAgentWallet, useUpdateAccountSettings } from './queries/useAgents'
export { useClaimBalance, useClaimableBalances, useCreateClaimableBalance } from './queries/useRequest'
export {
  useCreateRampUser,
  usePayRampOrder,
  useRampOrder,
  useRampOrders,
  useSellQuote,
} from './queries/useRamp'
