/**
 * One function per route, grouped by domain. Thin on purpose: no caching, no
 * state, no retries — that is the query layer's job.
 */
import { ApiClient } from './client'
import type {
  HealthResponse,
  MeResponse,
  NonceChallenge,
  OnRampQuote,
  PayoutAccountCheck,
  PaymentVerification,
  ProfileView,
  RampOrderPage,
  RampOrderView,
  RampUserView,
  SavedPayoutAccount,
  SellQuoteView,
  SessionGrant,
  WalletView,
  WithdrawalView,
} from './types'

/** What `/auth/verify` needs: the challenge, the signature, and how it was made. */
export interface SignInProof {
  address: string
  nonce: string
  signature: string
  /** Only for schemes that sign with a key other than the account. */
  signer?: string
  scheme?: 'sep53' | 'cavos'
}

export interface PayoutDetails {
  country: string
  accountNumber: string
  bankCode: string
}

export interface SellQuoteInput {
  /** A saved account wins over the raw fields, and keeps the number off the wire. */
  payoutAccountId?: string
  country?: string
  accountNumber?: string
  bankCode?: string
  /** Major units, e.g. `1500` for 1,500 PHP. */
  amount: number
  chainId?: string
  settlementCurrency?: string
}

export interface SavePayoutAccountInput extends PayoutDetails {
  beneficiaryName?: string
  isDefault?: boolean
}

export interface OrderPageInput {
  limit?: number
  cursor?: string
  direction?: 'on' | 'off'
}

export function createApi(client: ApiClient) {
  return {
    health: (): Promise<HealthResponse> => client.get<HealthResponse>('/health'),

    auth: {
      nonce: (address: string, purpose?: string): Promise<NonceChallenge> =>
        client.post<NonceChallenge>('/auth/nonce', { body: { address, purpose } }),

      verify: (proof: SignInProof): Promise<SessionGrant> =>
        client.post<SessionGrant>('/auth/verify', { body: proof }),

      refresh: (token: string): Promise<SessionGrant> =>
        client.post<SessionGrant>('/auth/refresh', { body: { token } }),

      logout: (): Promise<void> => client.post<void>('/auth/logout'),

      me: (): Promise<MeResponse> => client.get<MeResponse>('/me'),
    },

    profiles: {
      byUsername: (username: string): Promise<ProfileView> =>
        client
          .get<{ profile: ProfileView }>(`/profiles/${encodeURIComponent(username)}`)
          .then((response) => response.profile),

      update: (input: { username?: string | null; avatarUrl?: string | null }): Promise<ProfileView> =>
        client.put<{ profile: ProfileView }>('/profiles/me', { body: input }).then((r) => r.profile),
    },

    wallets: {
      list: (): Promise<WalletView[]> =>
        client.get<{ wallets: WalletView[] }>('/wallets').then((r) => r.wallets),

      provision: (
        input: { walletType: string; label?: string },
        idempotencyKey: string,
      ): Promise<{ wallet: WalletView; replayed: boolean }> =>
        client.post<{ wallet: WalletView; replayed: boolean }>('/wallets/provision', {
          body: input,
          idempotencyKey,
        }),

      withdraw: (
        walletId: string,
        input: { amount: string; assetId: string; recipientAddress: string },
        idempotencyKey: string,
      ): Promise<{ withdrawal: WithdrawalView; replayed: boolean }> =>
        client.post<{ withdrawal: WithdrawalView; replayed: boolean }>(
          `/wallets/${encodeURIComponent(walletId)}/withdraw`,
          { body: input, idempotencyKey },
        ),

      withdrawal: (walletId: string, withdrawalId: string): Promise<WithdrawalView> =>
        client
          .get<{ withdrawal: WithdrawalView }>(
            `/wallets/${encodeURIComponent(walletId)}/withdrawals/${encodeURIComponent(withdrawalId)}`,
          )
          .then((r) => r.withdrawal),
    },

    ramp: {
      /** 201 when the user is new, 200 when it already existed. */
      ensureUser: (): Promise<{ user: RampUserView; created: boolean }> =>
        client.post<{ user: RampUserView }>('/ramp/users').then((r) => ({ user: r.user, created: true })),

      user: (id: string): Promise<RampUserView> =>
        client.get<{ user: RampUserView }>(`/ramp/users/${encodeURIComponent(id)}`).then((r) => r.user),

      markets: (id: string): Promise<unknown> =>
        client.get<{ markets: unknown }>(`/ramp/users/${encodeURIComponent(id)}/markets`).then((r) => r.markets),

      kycLink: (id: string): Promise<{ url: string }> =>
        client.post<{ url: string }>(`/ramp/users/${encodeURIComponent(id)}/kyc-link`),

      linkWallet: (
        id: string,
        input: { address: string; nonce: string; signature: string },
      ): Promise<WalletView> =>
        client
          .post<{ wallet: WalletView }>(`/ramp/users/${encodeURIComponent(id)}/wallet`, { body: input })
          .then((r) => r.wallet),

      banks: (country: string): Promise<unknown> =>
        client.get<unknown>('/ramp/banks', { query: { country } }),

      checkPayoutAccount: (input: PayoutDetails): Promise<PayoutAccountCheck> =>
        client.post<PayoutAccountCheck>('/ramp/payout-accounts/verify', { body: input }),

      payoutAccounts: (): Promise<SavedPayoutAccount[]> =>
        client
          .get<{ accounts: SavedPayoutAccount[] }>('/ramp/payout-accounts')
          .then((r) => r.accounts),

      savePayoutAccount: (
        input: SavePayoutAccountInput,
      ): Promise<{ account: SavedPayoutAccount; created: boolean }> =>
        client.post<{ account: SavedPayoutAccount; created: boolean }>('/ramp/payout-accounts', {
          body: input,
        }),

      removePayoutAccount: (id: string): Promise<void> =>
        client.delete<void>(`/ramp/payout-accounts/${encodeURIComponent(id)}`),

      setDefaultPayoutAccount: (id: string): Promise<SavedPayoutAccount> =>
        client
          .post<{ account: SavedPayoutAccount }>(
            `/ramp/payout-accounts/${encodeURIComponent(id)}/default`,
            {},
          )
          .then((r) => r.account),

      onRampQuote: (input: { qrString: string; chainId?: string }): Promise<OnRampQuote> =>
        client.post<OnRampQuote>('/ramp/quote', { body: input }),

      sellQuote: (input: SellQuoteInput): Promise<SellQuoteView> =>
        client.post<SellQuoteView>('/ramp/sell/quote', { body: input }),

      placeOrder: (
        quoteId: string,
        idempotencyKey: string,
      ): Promise<{ order: RampOrderView; replayed: boolean }> =>
        client.post<{ order: RampOrderView }>('/ramp/orders', {
          body: { quoteId },
          idempotencyKey,
        }).then((r) => ({ order: r.order, replayed: false })),

      order: (id: string): Promise<RampOrderView> =>
        client.get<{ order: RampOrderView }>(`/ramp/orders/${encodeURIComponent(id)}`).then((r) => r.order),

      orders: (input: OrderPageInput = {}): Promise<RampOrderPage> =>
        client.get<RampOrderPage>('/ramp/orders', {
          query: { limit: input.limit, cursor: input.cursor, direction: input.direction },
        }),

      verifyPayment: (id: string, txHash: string): Promise<PaymentVerification> =>
        client.post<PaymentVerification>(`/ramp/orders/${encodeURIComponent(id)}/verify`, {
          body: { txHash },
        }),
    },
  }
}

export type Api = ReturnType<typeof createApi>
