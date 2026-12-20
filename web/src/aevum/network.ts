/**
 * Which Stellar network the app is on.
 *
 * A Stellar address is the same on testnet and mainnet, so every read, every
 * cache key and every signature has to agree on one network at a time. This
 * module is that single answer; nothing else may read the network from env.
 *
 * Persisted in localStorage: the choice is a preference, not a secret, and it
 * should survive a refresh and a new tab. The session token is deliberately not
 * carried across a switch — see `setStellarNetwork`.
 */
import { useSyncExternalStore } from 'react'
import { env } from './env'
import { sessionStore } from './session'

export type StellarNetwork = 'testnet' | 'mainnet'

export interface StellarNetworkConfig {
  key: StellarNetwork
  label: string
  horizonUrl: string
  networkPassphrase: string
  usdc: { code: string; issuer: string }
  /** Soroban RPC, for the contracts. Horizon cannot read or write them. */
  sorobanRpcUrl: string
  /** The yield vault on this network, or `null` where none is deployed. */
  vault: string | null
  /** False while the API cannot tell this network's rows from the other's. */
  enabled: boolean
}

/** Circle's mainnet USDC issuer, checked against Horizon (2.6M authorized accounts). */
const MAINNET_USDC_ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN'

export const STELLAR_NETWORKS: Record<StellarNetwork, StellarNetworkConfig> = {
  testnet: {
    key: 'testnet',
    label: 'Testnet',
    horizonUrl: env.horizonUrl,
    networkPassphrase: env.networkPassphrase,
    usdc: env.usdc,
    sorobanRpcUrl: env.vault.rpcUrl,
    vault: env.vault.address,
    enabled: true,
  },
  mainnet: {
    key: 'mainnet',
    label: 'Mainnet',
    horizonUrl: 'https://horizon.stellar.org',
    networkPassphrase: 'Public Global Stellar Network ; September 2015',
    usdc: { code: env.usdc.code, issuer: MAINNET_USDC_ISSUER },
    sorobanRpcUrl: env.vault.rpcUrl,
    // No mainnet vault is deployed, and a testnet contract id on mainnet would
    // be a different contract or nothing at all.
    vault: null,
    // Reads would work; writes would not. The API has no network column, so a
    // mainnet withdrawal and a testnet one are the same row to the server.
    enabled: false,
  },
}

const STORAGE_KEY = 'aevum.stellar-network'

function isNetwork(value: unknown): value is StellarNetwork {
  return value === 'testnet' || value === 'mainnet'
}

function readStored(): StellarNetwork | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    // A stored choice from a build where the network was enabled must not
    // outlive that decision.
    return isNetwork(raw) && STELLAR_NETWORKS[raw].enabled ? raw : null
  } catch {
    // Storage can be blocked (private mode, previews). The default is fine.
    return null
  }
}

/** `null` on the server, so the env default is used for the first render. */
let current: StellarNetwork | null = readStored()
const listeners = new Set<() => void>()

export function currentNetwork(): StellarNetwork {
  return current ?? env.cavos.network
}

export function networkConfig(network: StellarNetwork = currentNetwork()): StellarNetworkConfig {
  return STELLAR_NETWORKS[network]
}

export function setStellarNetwork(next: StellarNetwork): void {
  if (!STELLAR_NETWORKS[next].enabled) {
    throw new Error(`Stellar ${next} is not enabled yet`)
  }
  if (current === next) return

  current = next
  try {
    window.localStorage.setItem(STORAGE_KEY, next)
  } catch {
    // See readStored().
  }
  // The token outlives the network it was issued for: the signed challenge says
  // nothing about which chain it authorises. Cheaper to sign again than to hold
  // a session whose meaning changed under the user.
  sessionStore.clear()

  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useStellarNetwork(): StellarNetwork {
  return useSyncExternalStore(subscribe, currentNetwork, () => env.cavos.network)
}
