/**
 * One function per route, grouped by domain. Thin on purpose: no caching, no
 * state, no retries — that is the query layer's job.
 */
import { ApiClient } from './client'
import type {
  AccountLedgerEntry,
  CardAgentIssue,
  CardAgentView,
  CardDetailView,
  CardNetwork,
  CardView,
  AccountLimits,
  AccountMember,
  AccountRole,
  AccountSummary,
  AccountView,
  HealthResponse,
  MeResponse,
  NonceChallenge,
  OnRampQuote,
  PayoutAccountCheck,
  PayoutPreview,
  PayoutRequestOutcome,
  PayoutRequestState,
  PayoutRequestView,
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
  const cardBase = (accountId: string, cardId: string) =>
    `/accounts/${encodeURIComponent(accountId)}/cards/${encodeURIComponent(cardId)}`

  return {
    /**
     * Cards. The server owns the limits and the chain owns the enforcement;
     * these calls only record what the passkey did and ask what the contract
     * says now.
     */
    cards: {
      network: (): Promise<CardNetwork> =>
        client.get<{ network: CardNetwork }>('/cards/network').then((r) => r.network),

      list: (accountId: string): Promise<CardView[]> =>
        client
          .get<{ cards: CardView[] }>(`/accounts/${encodeURIComponent(accountId)}/cards`)
          .then((r) => r.cards),

      get: (accountId: string, cardId: string): Promise<CardDetailView> =>
        client.get<{ card: CardDetailView }>(cardBase(accountId, cardId)).then((r) => r.card),

      create: (accountId: string, input: { label: string; asset: string; issuer?: string }) =>
        client
          .post<{ card: CardView; network: CardNetwork }>(
            `/accounts/${encodeURIComponent(accountId)}/cards`,
            { body: input },
          )
          .then((r) => r.card),

      activate: (
        accountId: string,
        cardId: string,
        input: { smartAccount: string; credentialId: string; wasmHash: string },
      ): Promise<CardView> =>
        client.post<{ card: CardView }>(`${cardBase(accountId, cardId)}/activate`, { body: input }).then((r) => r.card),

      fund: (accountId: string, cardId: string, amount: string): Promise<CardView> =>
        client.post<{ card: CardView }>(`${cardBase(accountId, cardId)}/fund`, { body: { amount } }).then((r) => r.card),

      freeze: (accountId: string, cardId: string): Promise<CardView> =>
        client.post<{ card: CardView }>(`${cardBase(accountId, cardId)}/freeze`, { body: {} }).then((r) => r.card),

      unfreeze: (accountId: string, cardId: string): Promise<CardView> =>
        client.post<{ card: CardView }>(`${cardBase(accountId, cardId)}/unfreeze`, { body: {} }).then((r) => r.card),

      issueAgent: (
        accountId: string,
        cardId: string,
        input: { label: string; limit: string; periodLedgers?: number },
      ): Promise<CardAgentIssue> =>
        client.post<CardAgentIssue>(`${cardBase(accountId, cardId)}/agents`, { body: input }),

      confirmAgent: (accountId: string, cardId: string, agentId: string, ruleId: number) =>
        client
          .post<{ agent: CardAgentView }>(
            `${cardBase(accountId, cardId)}/agents/${encodeURIComponent(agentId)}/confirm`,
            { body: { ruleId } },
          )
          .then((r) => r.agent),

      revokeAgent: (accountId: string, cardId: string, agentId: string): Promise<CardAgentView> =>
        client
          .post<{ agent: CardAgentView }>(
            `${cardBase(accountId, cardId)}/agents/${encodeURIComponent(agentId)}/revoke`,
            { body: {} },
          )
          .then((r) => r.agent),
    },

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

    accounts: {
      list: (): Promise<AccountSummary[]> =>
        client.get<{ accounts: AccountSummary[] }>('/accounts').then((r) => r.accounts),

      create: (input: {
        name: string
        kind?: 'household' | 'team'
        limits?: Partial<AccountLimits>
      }): Promise<AccountView> =>
        client.post<{ account: AccountView }>('/accounts', { body: input }).then((r) => r.account),

      get: (id: string): Promise<AccountView> =>
        client
          .get<{ account: AccountView }>(`/accounts/${encodeURIComponent(id)}`)
          .then((r) => r.account),

      addMember: (
        id: string,
        input: { address: string; role: AccountRole },
      ): Promise<AccountMember> =>
        client
          .post<{ member: AccountMember }>(`/accounts/${encodeURIComponent(id)}/members`, {
            body: input,
          })
          .then((r) => r.member),

      removeMember: (id: string, memberId: string): Promise<void> =>
        client.delete<void>(
          `/accounts/${encodeURIComponent(id)}/members/${encodeURIComponent(memberId)}`,
        ),

      updateLimits: (id: string, limits: Partial<AccountLimits>): Promise<AccountView> =>
        client
          .put<{ account: AccountView }>(`/accounts/${encodeURIComponent(id)}/limits`, {
            body: limits,
          })
          .then((r) => r.account),

      createWallet: (
        id: string,
        input: { label?: string },
        idempotencyKey: string,
      ): Promise<{ wallet: WalletView; replayed: boolean }> =>
        client.post<{ wallet: WalletView; replayed: boolean }>(
          `/accounts/${encodeURIComponent(id)}/wallets`,
          { body: input, idempotencyKey },
        ),

      ledger: (id: string, limit = 50): Promise<AccountLedgerEntry[]> =>
        client
          .get<{ entries: AccountLedgerEntry[] }>(`/accounts/${encodeURIComponent(id)}/ledger`, {
            query: { limit },
          })
          .then((r) => r.entries),

      /** Would this payout pay now, ask the owner, or be refused? Nothing moves. */
      preview: (
        id: string,
        input: { assetId: string; amount: string },
      ): Promise<PayoutPreview> =>
        client.post<PayoutPreview>(`/accounts/${encodeURIComponent(id)}/preview`, {
          body: input,
        }),
    },

    payoutRequests: {
      /**
       * The child's one call. Under the limit it pays and answers `executed`;
       * over it, it opens a request and answers `pending`.
       */
      create: (
        accountId: string,
        input: {
          walletId: string
          assetId: string
          amount: string
          recipientAddress: string
          memo?: string
        },
        idempotencyKey: string,
      ): Promise<PayoutRequestOutcome> =>
        client.post<PayoutRequestOutcome>(
          `/accounts/${encodeURIComponent(accountId)}/payout-requests`,
          { body: input, idempotencyKey },
        ),

      list: (accountId: string, state?: PayoutRequestState): Promise<PayoutRequestView[]> =>
        client
          .get<{ requests: PayoutRequestView[] }>(
            `/accounts/${encodeURIComponent(accountId)}/payout-requests`,
            { query: { state } },
          )
          .then((r) => r.requests),

      get: (accountId: string, requestId: string): Promise<PayoutRequestView> =>
        client
          .get<{ request: PayoutRequestView }>(
            `/accounts/${encodeURIComponent(accountId)}/payout-requests/${encodeURIComponent(requestId)}`,
          )
          .then((r) => r.request),

      approve: (
        accountId: string,
        requestId: string,
      ): Promise<{ request: PayoutRequestView; payout: unknown }> =>
        client.post<{ request: PayoutRequestView; payout: unknown }>(
          `/accounts/${encodeURIComponent(accountId)}/payout-requests/${encodeURIComponent(requestId)}/approve`,
          {},
        ),

      deny: (
        accountId: string,
        requestId: string,
        reason?: string,
      ): Promise<PayoutRequestView> =>
        client
          .post<{ request: PayoutRequestView }>(
            `/accounts/${encodeURIComponent(accountId)}/payout-requests/${encodeURIComponent(requestId)}/deny`,
            { body: reason === undefined ? {} : { reason } },
          )
          .then((r) => r.request),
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

      kycLink: (id: string): Promise<{ kycUrl: string; kycStatus: string }> =>
        client.post<{ kycUrl: string; kycStatus: string }>(`/ramp/users/${encodeURIComponent(id)}/kyc-link`),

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
