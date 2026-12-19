/**
 * Risk labels, derived from what the venue reports rather than from its
 * marketing.
 *
 * The point of a label is to be actionable, so each one is a fact plus a
 * consequence: "89% utilised" is not a label, "you may not be able to withdraw"
 * is. Nothing here claims an audit — we have not read one for any of these, and
 * saying "audited" on the strength of a docs page is how people lose money.
 */
import { SCALE_7, toBps } from './rate'
import { freeLiquidity, type VenueQuote } from './types'

export type RiskLevel = 'info' | 'warn' | 'danger'

export interface RiskLabel {
  id: string
  level: RiskLevel
  /** What is true. */
  fact: string
  /** What it means for the money. */
  consequence: string
}

/** Utilisation above which a withdrawal may not fill in one go. */
const TIGHT = 9_000_000n
/** Below this, the pool is not a venue yet, whatever its curve says. */
const EMPTY = 1_000_000_000n

export function riskLabels(quote: VenueQuote): RiskLabel[] {
  const labels: RiskLabel[] = []

  if (!quote.available) {
    labels.push({
      id: 'unavailable',
      level: 'danger',
      fact: quote.unavailableReason ?? 'the venue did not answer',
      consequence: 'no rate to route to; money placed here could not be quoted or moved',
    })
    return labels
  }

  const utilPct = (toBps(quote.utilisation) / 100).toFixed(2)
  if (quote.utilisation >= TIGHT) {
    labels.push({
      id: 'illiquid',
      level: 'danger',
      fact: `${utilPct}% of the pool is lent out`,
      consequence: `only ${(Number(freeLiquidity(quote)) / 1e7).toFixed(0)} can leave before borrowers repay`,
    })
  } else if (quote.utilisation > 0n) {
    labels.push({
      id: 'liquid',
      level: 'info',
      fact: `${utilPct}% utilised`,
      consequence: 'withdrawals are covered by idle balance',
    })
  }

  if (quote.supplied < EMPTY) {
    labels.push({
      id: 'thin',
      level: 'warn',
      fact: `only ${(Number(quote.supplied) / 1e7).toFixed(0)} supplied`,
      consequence: 'a small position moves the rate, and there may be no borrowers to earn from',
    })
  }

  if (quote.supplyApr === 0n) {
    labels.push({
      id: 'no-yield',
      level: 'warn',
      fact: 'nobody is borrowing, so suppliers earn nothing',
      consequence: 'moving money here changes the custody risk without changing the return',
    })
  }

  if (quote.backstopRate > 0n) {
    labels.push({
      id: 'backstop-cut',
      level: 'info',
      fact: `${(toBps(quote.backstopRate) / 100).toFixed(1)}% of interest goes to the backstop`,
      consequence: 'the supplier keeps the rest; the cut is already in the quoted rate',
    })
  }

  if (quote.venue.network === 'testnet') {
    labels.push({
      id: 'testnet',
      level: 'warn',
      fact: 'testnet deployment',
      consequence: 'no real liquidity; the rate is a rehearsal, not a return',
    })
  }

  // The index records audits per protocol; an empty list means none on record,
  // which is not proof that none happened — so the wording claims only that.
  const audits = quote.venue.audits ?? []
  if (audits.length === 0) {
    labels.push({
      id: 'unaudited',
      level: 'warn',
      fact: 'no audit report is on record for this protocol',
      consequence: 'the code holding the money has not been publicly reviewed as far as the ecosystem index knows',
    })
  } else {
    labels.push({
      id: 'audited',
      level: 'info',
      fact: `${audits.length} audit report${audits.length === 1 ? '' : 's'} on record, latest ${audits[0]?.auditor} ${audits[0]?.date}`,
      consequence: 'an audit is a snapshot of one commit, not a guarantee — check the date against the deployed wasm',
    })
  }

  if (quote.venue.projectStatus === 'unknown' || quote.venue.projectStatus === undefined) {
    labels.push({
      id: 'status-unknown',
      level: 'warn',
      fact: 'the team has not stated an operating status',
      consequence: 'if the project stops maintaining the pool, the rate stays quotable while the exit narrows',
    })
  } else if (quote.venue.projectStatus !== 'operating') {
    labels.push({
      id: 'not-operating',
      level: 'danger',
      fact: `the project is listed as ${quote.venue.projectStatus.replace('_', ' ')}`,
      consequence: 'do not route new money here',
    })
  }

  if (quote.venue.kind === 'vault') {
    labels.push({
      id: 'wrapped',
      level: 'warn',
      fact: 'a vault over other venues',
      consequence: 'the risk is the underlying venue plus the vault contract and its fee',
    })
  }

  if (quote.supplyApr > 0n && quote.supplied < EMPTY) {
    labels.push({
      id: 'rate-fragile',
      level: 'warn',
      fact: 'a high rate on a small pool',
      consequence: 'it moves as soon as anyone deposits, and the exit is only as deep as the pool',
    })
  }

  return labels
}

/** The single worst level, for sorting and colour. */
export function worstLevel(labels: RiskLabel[]): RiskLevel {
  if (labels.some((label) => label.level === 'danger')) return 'danger'
  if (labels.some((label) => label.level === 'warn')) return 'warn'
  return 'info'
}

/** True when a quote is worth routing to at all. */
export function isRoutable(quote: VenueQuote, maxUtilisation: bigint = SCALE_7): boolean {
  return quote.available && quote.utilisation <= maxUtilisation && quote.supplyApr > 0n
}
