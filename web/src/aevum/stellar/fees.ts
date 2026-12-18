/**
 * What a transaction should cost right now.
 *
 * The base fee is 100 stroops, but a busy ledger charges more and a transaction
 * that underbids fails with `tx_insufficient_fee`. Horizon publishes what was
 * actually paid, which is the only honest basis for a bid.
 */
import { server } from './horizon'

export interface FeeStats {
  baseFee: bigint
  /** What to put in the envelope: base fee, or the p90 actually paid. */
  recommended: bigint
  capacityUsage: number
}

export interface LedgerInfo {
  sequence: number
  closedAt: string
  protocolVersion: number
}

export async function getFeeStats(): Promise<FeeStats> {
  const stats = await server().feeStats()
  const baseFee = BigInt(stats.last_ledger_base_fee ?? '100')
  const p90 = BigInt(stats.fee_charged?.p90 ?? stats.max_fee?.p90 ?? baseFee.toString())

  // Never below base; never more than 100x base, which is a guard against a
  // single anomalous ledger setting the price for everyone.
  const ceiling = baseFee * 100n
  const recommended = p90 > baseFee ? (p90 > ceiling ? ceiling : p90) : baseFee

  return {
    baseFee,
    recommended,
    capacityUsage: Number(stats.ledger_capacity_usage ?? 0),
  }
}

export async function getLatestLedger(): Promise<LedgerInfo> {
  const page = await server().ledgers().order('desc').limit(1).call()
  const latest = page.records[0]
  return {
    sequence: Number(latest?.sequence ?? 0),
    closedAt: String(latest?.closed_at ?? ''),
    protocolVersion: Number(latest?.protocol_version ?? 0),
  }
}
