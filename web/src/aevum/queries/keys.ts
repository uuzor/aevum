import { currentNetwork } from '../network'

/** One place for cache keys, so invalidation cannot drift from what was cached. */
export const queryKeys = {
  // API (our backend)
  health: ['health'] as const,
  me: ['me'] as const,
  profile: (username: string) => ['profile', username] as const,
  wallets: ['wallets'] as const,
  withdrawal: (walletId: string, withdrawalId: string) =>
    ['wallets', walletId, 'withdrawals', withdrawalId] as const,
  rampUser: ['ramp', 'user'] as const,
  rampOrders: (direction?: 'on' | 'off') => ['ramp', 'orders', direction ?? 'all'] as const,
  rampOrder: (id: string) => ['ramp', 'order', id] as const,
  payoutAccounts: ['ramp', 'payout-accounts'] as const,

  // Shared accounts. Named apart from `account`, which is a Horizon read.
  accounts: ['accounts'] as const,
  sharedAccount: (id: string) => ['accounts', id] as const,
  sharedAccountLedger: (id: string) => ['accounts', id, 'ledger'] as const,
  payoutRequests: (id: string, state?: string) =>
    ['accounts', id, 'requests', state ?? 'all'] as const,

  // Agent cards.
  cardNetwork: ['cards', 'network'] as const,
  cards: (accountId: string) => ['cards', accountId] as const,
  card: (accountId: string, cardId: string) => ['cards', accountId, cardId] as const,

  // Horizon (chain). The network is part of every key: one address exists on
  // both chains, so without it a testnet balance would answer a mainnet query.
  account: (address: string) => ['chain', currentNetwork(), 'account', address] as const,
  history: (address: string) => ['chain', currentNetwork(), 'history', address] as const,
  fees: ['chain', currentNetwork(), 'fees'] as const,
  assets: (code: string) => ['chain', currentNetwork(), 'assets', code] as const,
  price: (code: string, issuer: string | null) =>
    ['chain', currentNetwork(), 'price', code, issuer] as const,
  ledger: ['chain', currentNetwork(), 'ledger'] as const,
  orderBook: (base: string, counter: string) =>
    ['chain', currentNetwork(), 'orderbook', base, counter] as const,
  offers: (address: string) => ['chain', currentNetwork(), 'offers', address] as const,
  claimables: (address: string) => ['chain', currentNetwork(), 'claimables', address] as const,
} as const
