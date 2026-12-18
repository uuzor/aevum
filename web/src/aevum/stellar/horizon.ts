/**
 * One Horizon client for the whole app, plus the network facts every other
 * module needs. Reads go straight to Horizon: they need no secret and no
 * backend involvement, which is the point of a self-custodial client.
 */
import { Horizon } from '@stellar/stellar-sdk'
import { env } from '../env'

let cached: Horizon.Server | null = null

export function server(): Horizon.Server {
  if (cached === null) {
    cached = new Horizon.Server(env.horizonUrl, {
      // The SDK retries; Horizon answers 429 under load and a silent retry beats
      // a spinner. Writes are never retried here — that is the caller's choice.
      allowHttp: env.horizonUrl.startsWith('http://'),
    })
  }
  return cached
}

export function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'response' in error &&
    (error as { response?: { status?: number } }).response?.status === 404
  )
}
