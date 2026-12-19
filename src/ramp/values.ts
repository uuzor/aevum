import { isTerminal } from '@gaian-network/sdk'
import type { OrderStatus } from '@gaian-network/sdk'

/**
 * Gaian reports the KYC process as finished only in these states. Anything else
 * (NOT_STARTED, PENDING, and whatever it adds later) may still move, so a
 * non-terminal status is a reason to keep reading, never a reason to give up.
 */
export const KYC_TERMINAL_STATUSES: ReadonlySet<string> = new Set(['APPROVED', 'REJECTED'])

/**
 * Stellar's chain id in Gaian's routing table. There is no SDK constant for it,
 * and the wrong value silently routes a quote to another chain.
 */
export const STELLAR_CHAIN_ID = 148

export const DEFAULT_SETTLEMENT_CURRENCY = 'USDC'

/**
 * Orders live about five minutes and the client polls while the user signs, so
 * the same freshness window as KYC keeps vendor traffic to one call per order
 * per five seconds without showing the user a stale state.
 */
export const ORDER_REFRESH_MS = 5_000

/**
 * Gaian's own read lags its write by several seconds, and the client polls this
 * API while the user sits on the Didit screen. Serving a reading younger than
 * this without asking the vendor again keeps one user's polling from becoming
 * a stream of vendor calls.
 */
export const KYC_REFRESH_MS = 5_000

export function isKycTerminal(status: string): boolean {
  return KYC_TERMINAL_STATUSES.has(status)
}

export function normalizeKycStatus(raw: string | null | undefined): string {
  const value = (raw ?? '').trim().toUpperCase()
  return value === '' ? 'UNKNOWN' : value
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Path ids are looked up in a `uuid` column, and Postgres rejects a malformed
 * value with a type error rather than an empty result — a 500 for what is
 * really a missing resource.
 */
export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value)
}

/**
 * The vendor's own terminal-state rule, not a list we maintain. A status we
 * forgot to classify would otherwise be re-polled forever.
 */
export function isTerminalOrderStatus(status: number): boolean {
  return Number.isFinite(status) && isTerminal(status as OrderStatus)
}
