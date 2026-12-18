/**
 * On-chain payment history for an address.
 *
 * `/payments` is a union of several record shapes, so every field is read
 * defensively and anything unrecognised becomes `other` rather than throwing:
 * one new Stellar operation type must not blank the activity feed.
 */
import { parseAmount } from '../money'
import type { AssetRef } from './account'
import { server } from './horizon'

export type HistoryKind = 'payment' | 'create_account' | 'path_payment' | 'account_merge' | 'other'

/** The two assets a path payment moves: what left, and what arrived. */
export interface PathLegs {
  sent: { amount: bigint | null; asset: AssetRef | null }
  received: { amount: bigint | null; asset: AssetRef | null }
}

export interface HistoryEntry {
  id: string
  kind: HistoryKind
  direction: 'in' | 'out'
  amount: bigint | null
  asset: AssetRef | null
  /** The other side of the movement: sender when in, recipient when out. */
  counterparty: string | null
  /** Set for path payments only: the amount alone cannot describe them. */
  path: PathLegs | null
  /** A path payment from this address to itself, which is what a swap looks like. */
  swap: boolean
  txHash: string
  createdAt: string
}

export interface HistoryPage {
  entries: HistoryEntry[]
  nextCursor: string | null
}

interface HorizonPayment {
  type?: string
  paging_token?: string
  transaction_hash?: string
  created_at?: string
  from?: string
  to?: string
  funder?: string
  account?: string
  into?: string
  amount?: string
  starting_balance?: string
  asset_type?: string
  asset_code?: string
  asset_issuer?: string
  source_amount?: string
  source_asset_type?: string
  source_asset_code?: string
  source_asset_issuer?: string
}

const KIND_BY_TYPE: Record<string, HistoryKind> = {
  payment: 'payment',
  create_account: 'create_account',
  path_payment_strict_send: 'path_payment',
  path_payment_strict_receive: 'path_payment',
  account_merge: 'account_merge',
}

export async function listPayments(
  address: string,
  options: { cursor?: string; limit?: number } = {},
): Promise<HistoryPage> {
  let request = server().payments().forAccount(address).order('desc').limit(options.limit ?? 20)
  if (options.cursor !== undefined) request = request.cursor(options.cursor)

  const page = await request.call()
  const records = page.records as unknown as HorizonPayment[]

  return {
    entries: records.map((record) => normalize(record, address)),
    nextCursor: page.records.length === 0 ? null : (records[records.length - 1]?.paging_token ?? null),
  }
}

function amountOrNull(text: string | undefined): bigint | null {
  if (text === undefined) return null
  try {
    return parseAmount(text)
  } catch {
    return null
  }
}

function assetOf(type: string | undefined, code: string | undefined, issuer: string | undefined): AssetRef | null {
  return type === undefined || type === 'native' ? null : { code: code ?? '', issuer: issuer ?? '' }
}

function normalize(record: HorizonPayment, address: string): HistoryEntry {
  const kind = KIND_BY_TYPE[record.type ?? ''] ?? 'other'

  // `create_account` pays the new account; `account_merge` moves everything to `into`.
  const amountText = record.amount ?? record.starting_balance ?? null
  const sender = record.from ?? record.funder ?? (kind === 'account_merge' ? record.account : undefined)
  const recipient = record.to ?? record.account ?? record.into

  const direction: HistoryEntry['direction'] = sender === address ? 'out' : 'in'
  const counterparty = direction === 'out' ? (recipient ?? null) : (sender ?? null)

  const asset = assetOf(record.asset_type, record.asset_code, record.asset_issuer)
  const path: PathLegs | null =
    kind === 'path_payment' && record.source_amount !== undefined
      ? {
          sent: {
            amount: amountOrNull(record.source_amount),
            asset: assetOf(record.source_asset_type, record.source_asset_code, record.source_asset_issuer),
          },
          received: { amount: amountOrNull(record.amount), asset },
        }
      : null

  return {
    id: record.paging_token ?? record.transaction_hash ?? `${kind}-${record.created_at ?? ''}`,
    kind,
    direction,
    amount: amountOrNull(amountText ?? undefined),
    asset,
    counterparty,
    path,
    swap: path !== null && record.from !== undefined && record.from === record.to,
    txHash: record.transaction_hash ?? '',
    createdAt: record.created_at ?? '',
  }
}
