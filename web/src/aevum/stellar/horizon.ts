/**
 * One Horizon client for the whole app, plus the network facts every other
 * module needs. Reads go straight to Horizon: they need no secret and no
 * backend involvement, which is the point of a self-custodial client.
 */
import { Horizon } from '@stellar/stellar-sdk'
import { currentNetwork, networkConfig } from '../network'

let cached: { network: string; server: Horizon.Server } | null = null

/** Rebuilt when the network changes: one client never serves two chains. */
export function server(): Horizon.Server {
  const network = currentNetwork()
  if (cached === null || cached.network !== network) {
    const { horizonUrl } = networkConfig(network)
    cached = {
      network,
      server: new Horizon.Server(horizonUrl, {
        // The SDK retries; Horizon answers 429 under load and a silent retry beats
        // a spinner. Writes are never retried here — that is the caller's choice.
        allowHttp: horizonUrl.startsWith('http://'),
      }),
    }
  }
  return cached.server
}

export function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'response' in error &&
    (error as { response?: { status?: number } }).response?.status === 404
  )
}
