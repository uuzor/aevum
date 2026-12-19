/**
 * Which Stellar network a request is about.
 *
 * One address exists on both chains, so every row, session and challenge has to
 * name the network it belongs to. The value arrives on the `x-aevum-network`
 * header and is defaulted rather than required: clients written before this
 * existed only ever talked to testnet.
 */
export const NETWORKS = ['testnet', 'mainnet'] as const

export type Network = (typeof NETWORKS)[number]

export const DEFAULT_NETWORK: Network = 'testnet'

export const NETWORK_HEADER = 'x-aevum-network'

export function isNetwork(value: unknown): value is Network {
  return value === 'testnet' || value === 'mainnet'
}

/** `null` for an unrecognised value, so callers can refuse rather than guess. */
export function parseNetwork(value: string | undefined | null): Network | null {
  if (value === undefined || value === null || value === '') return DEFAULT_NETWORK
  return isNetwork(value) ? value : null
}

/** The line the wallet shows, and the server verifies. */
export function networkLabel(network: Network): string {
  return network === 'mainnet' ? 'Stellar Mainnet' : 'Stellar Testnet'
}
