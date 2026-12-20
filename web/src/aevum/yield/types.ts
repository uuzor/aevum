/**
 * What a yield venue is, as far as the router is concerned.
 *
 * A quote is either a number or an explanation. Venues break — a contract is
 * deployed but never initialised, a pool is emptied, an RPC is down — and a
 * router that treats "no answer" as "zero yield" will quietly leave money in the
 * worst place. So `unavailable` carries the reason it was observed, verbatim.
 */

export type VenueKind = 'lending' | 'vault' | 'lp'
export type VenueNetwork = 'mainnet' | 'testnet'

export interface VenueSpec {
  id: string
  label: string
  protocol: string
  network: VenueNetwork
  kind: VenueKind
  /** The pool or vault contract, `C…`. */
  contract: string
  /** The asset being supplied, `C…`; the SAC address. */
  asset: string
  /** Where the number comes from, so a reader can check it. */
  source: string
  /**
   * Audit reports on record for the protocol, newest first, from the Lumen Loop
   * ecosystem export (audit data itself sourced from Soroban Security). Audits
   * attach to a protocol, not to one pool: every Blend pool inherits Blend's.
   * An empty list means none are on record, which is not the same as none done.
   */
  audits?: AuditRef[]
  /** The project's own stated operating status, from the same export. */
  projectStatus?: 'operating' | 'paused' | 'shut_down' | 'acquired' | 'became_another' | 'unknown'
}

export interface AuditRef {
  auditor: string
  /** Publication date, `YYYY-MM-DD`. */
  date: string
  url: string
}

export interface VenueQuote {
  venue: VenueSpec
  /** True when the venue answered and the numbers below mean something. */
  available: boolean
  /** Why not, when `available` is false. The venue's own error, not a guess. */
  unavailableReason?: string
  /** Annual supply rate, 7dp. Zero is a real answer. */
  supplyApr: bigint
  /** Annual borrow rate, 7dp; the demand side that produces the supply rate. */
  borrowApr: bigint
  /** Compounded from `supplyApr`. */
  apy: number
  /** Current utilisation, 7dp. */
  utilisation: bigint
  /** Underlying supplied, in the asset's own decimals. */
  supplied: bigint
  /** Underlying borrowed. `supplied − borrowed` is what can leave right now. */
  borrowed: bigint
  /** The backstop's cut of interest, 7dp. */
  backstopRate: bigint
  /** When this was read, ms since epoch. */
  readAt: number
}

/** Underlying the supplier can withdraw today, in asset decimals. */
export function freeLiquidity(quote: VenueQuote): bigint {
  const free = quote.supplied - quote.borrowed
  return free > 0n ? free : 0n
}
