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

  // Horizon (chain)
  account: (address: string) => ['chain', 'account', address] as const,
  history: (address: string) => ['chain', 'history', address] as const,
  fees: ['chain', 'fees'] as const,
  ledger: ['chain', 'ledger'] as const,
  orderBook: (base: string, counter: string) => ['chain', 'orderbook', base, counter] as const,
  offers: (address: string) => ['chain', 'offers', address] as const,
  claimables: (address: string) => ['chain', 'claimables', address] as const,
} as const
