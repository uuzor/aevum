/**
 * Asking to be paid.
 *
 * Two mechanisms, for two different situations. A **claimable balance** puts the
 * money on-chain now, in the payer's transaction, but lets only the named
 * claimant take it — optionally before a deadline, after which the payer can
 * reclaim it. A **SEP-7 URI** is the opposite: no money moves, it is just a
 * portable request that any Stellar wallet understands.
 */
import { Claimant, Operation, type xdr } from '@stellar/stellar-sdk'
import { parseAmount, toDecimalString } from '../money'
import type { AssetRef } from './account'
import { assertAmount, assemble, toAsset, type BuildContext } from './build'
import { server } from './horizon'

export interface ClaimableBalanceView {
  id: string
  asset: AssetRef | null
  amount: bigint
  sponsor: string | null
  claimants: string[]
  /** `null` when the claimant may claim at any time. */
  claimableUntil: string | null
}

interface HorizonClaimableBalance {
  id: string
  asset: string
  amount: string
  sponsor?: string
  claimants?: {
    destination: string
    predicate: { unconditional?: boolean; not?: { abs_before?: string } }
  }[]
}

export async function listClaimableBalances(address: string): Promise<ClaimableBalanceView[]> {
  const page = await server().claimableBalances().claimant(address).call()
  const records = page.records as unknown as HorizonClaimableBalance[]

  return records.map((record) => ({
    id: record.id,
    asset: parseAssetId(record.asset),
    amount: parseAmount(record.amount),
    sponsor: record.sponsor ?? null,
    claimants: (record.claimants ?? []).map((claimant) => claimant.destination),
    claimableUntil: readDeadline(record.claimants ?? []),
  }))
}

/**
 * `asset` arrives as `CODE:ISSUER`, or `native`.
 */
function parseAssetId(value: string): AssetRef | null {
  if (value === 'native') return null
  const [code, issuer] = value.split(':')
  return { code: code ?? '', issuer: issuer ?? '' }
}

function readDeadline(claimants: { predicate: { not?: { abs_before?: string } } }[]): string | null {
  for (const claimant of claimants) {
    const absBefore = claimant.predicate.not?.abs_before
    if (absBefore !== undefined) return absBefore
  }
  return null
}

/**
 * Locks `amount` for `claimant` until `claimableUntil` (or forever). After the
 * deadline the payer can reclaim it, which is what makes this safe for an
 * unpaid invoice rather than a gift.
 */
export function buildCreateClaimableBalance(
  input: BuildContext & {
    asset: AssetRef | null
    amount: bigint
    claimant: string
    claimableUntil?: Date
  },
): string {
  assertAmount(input.amount, 'amount')

  const predicate =
    input.claimableUntil === undefined
      ? Claimant.predicateUnconditional()
      : Claimant.predicateBeforeAbsoluteTime(String(Math.floor(input.claimableUntil.getTime() / 1000)))

  return assemble(input, [
    Operation.createClaimableBalance({
      asset: toAsset(input.asset),
      amount: toDecimalString(input.amount),
      claimants: [new Claimant(input.claimant, predicate)],
    }),
  ] as xdr.Operation[])
}

export function buildClaimClaimableBalance(input: BuildContext & { balanceId: string }): string {
  return assemble(input, [
    Operation.claimClaimableBalance({ balanceId: input.balanceId }),
  ] as xdr.Operation[])
}

export interface Sep7Payment {
  destination: string
  amount?: string
  assetCode?: string
  assetIssuer?: string
  memo?: string
  memoType?: 'MEMO_TEXT' | 'MEMO_ID' | 'MEMO_HASH' | 'MEMO_RETURN'
  msg?: string
  networkPassphrase?: string
}

/** A `web+stellar:pay` link: the request as a QR code or a shareable string. */
export function buildSep7Uri(input: Sep7Payment): string {
  if (!/^G[A-Z2-7]{55}$/.test(input.destination)) {
    throw new Error('SEP-7 destination must be a Stellar account id')
  }
  if ((input.assetCode === undefined) !== (input.assetIssuer === undefined)) {
    throw new Error('SEP-7 needs both asset_code and asset_issuer, or neither for XLM')
  }

  const params = new URLSearchParams({ destination: input.destination })
  if (input.amount !== undefined) params.set('amount', input.amount)
  if (input.assetCode !== undefined) params.set('asset_code', input.assetCode)
  if (input.assetIssuer !== undefined) params.set('asset_issuer', input.assetIssuer)
  if (input.memo !== undefined) params.set('memo', input.memo)
  if (input.memoType !== undefined) params.set('memo_type', input.memoType)
  if (input.msg !== undefined) params.set('msg', input.msg)
  if (input.networkPassphrase !== undefined) params.set('network_passphrase', input.networkPassphrase)

  return `web+stellar:pay?${params.toString()}`
}

/** Reads a link produced by any wallet, not just this app. */
export function parseSep7Uri(uri: string): Sep7Payment {
  const parsed = new URL(uri)
  if (parsed.protocol !== 'web+stellar:' || parsed.pathname !== 'pay') {
    throw new Error(`not a SEP-7 pay link: ${uri}`)
  }

  const destination = parsed.searchParams.get('destination')
  if (destination === null || !/^G[A-Z2-7]{55}$/.test(destination)) {
    throw new Error('SEP-7 link has no valid destination')
  }

  const memoType = parsed.searchParams.get('memo_type')
  return {
    destination,
    ...(read(parsed, 'amount') === undefined ? {} : { amount: read(parsed, 'amount') as string }),
    ...(read(parsed, 'asset_code') === undefined ? {} : { assetCode: read(parsed, 'asset_code') as string }),
    ...(read(parsed, 'asset_issuer') === undefined ? {} : { assetIssuer: read(parsed, 'asset_issuer') as string }),
    ...(read(parsed, 'memo') === undefined ? {} : { memo: read(parsed, 'memo') as string }),
    ...(memoType === null ? {} : { memoType: memoType as Sep7Payment['memoType'] }),
    ...(read(parsed, 'msg') === undefined ? {} : { msg: read(parsed, 'msg') as string }),
    ...(read(parsed, 'network_passphrase') === undefined
      ? {}
      : { networkPassphrase: read(parsed, 'network_passphrase') as string }),
  }
}

function read(uri: URL, key: string): string | undefined {
  return uri.searchParams.get(key) ?? undefined
}
