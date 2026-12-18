import type { Network } from '../../network.ts'
import type { Queryable } from '../client.ts'
import { isUniqueViolation } from '../errors.ts'
import type { RampDirection, RampOrderRow, RampPayout, RampQuoteRow, RampUserRow } from '../types.ts'
import { replayOrConflict, type Replay } from './idempotency.ts'

/**
 * One Gaian user per address per network — the vendor enforces the same rule,
 * and `(owner_address, network) UNIQUE` is what makes the route idempotent.
 */
export async function upsertRampUser(
  db: Queryable,
  input: { ownerAddress: string; network: Network; gaianUserId: string; kycStatus?: string },
): Promise<RampUserRow> {
  const rows = await db.query<RampUserRow>(
    `INSERT INTO ramp_users (owner_address, network, gaian_user_id, kyc_status)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (owner_address, network) DO UPDATE
       SET gaian_user_id = EXCLUDED.gaian_user_id,
           kyc_status = EXCLUDED.kyc_status
     RETURNING *`,
    [input.ownerAddress, input.network, input.gaianUserId, input.kycStatus ?? 'NOT_STARTED'],
  )
  return rows[0]!
}

export async function findRampUserForOwner(
  db: Queryable,
  ownerAddress: string,
  network: Network,
): Promise<RampUserRow | null> {
  return db.one<RampUserRow>('SELECT * FROM ramp_users WHERE owner_address = $1 AND network = $2', [
    ownerAddress,
    network,
  ])
}

export async function findRampUserById(
  db: Queryable,
  id: string,
  ownerAddress: string,
  network: Network,
): Promise<RampUserRow | null> {
  return db.one<RampUserRow>(
    'SELECT * FROM ramp_users WHERE id = $1 AND owner_address = $2 AND network = $3',
    [id, ownerAddress, network],
  )
}

export async function updateRampUserKyc(
  db: Queryable,
  input: { ownerAddress: string; network: Network; kycStatus: string },
): Promise<RampUserRow | null> {
  const rows = await db.query<RampUserRow>(
    'UPDATE ramp_users SET kyc_status = $3 WHERE owner_address = $1 AND network = $2 RETURNING *',
    [input.ownerAddress, input.network, input.kycStatus],
  )
  return rows[0] ?? null
}

export interface CreateRampOrderInput {
  ownerAddress: string
  network: Network
  gaianOrderId: string
  quoteId: string
  direction: RampDirection
  payout?: RampPayout | null
  status: string
  fiatAmount: string
  fiatCurrency: string
  settlementAmount: string
  settlementCurrency: string
  depositAddress: string
  referenceId: string
  requestHash: string
  statusLabel?: string | null
  memo?: string | null
  encodedTransaction?: string | null
  expiresAt?: Date | null
}

export async function findRampOrderByReference(
  db: Queryable,
  ownerAddress: string,
  referenceId: string,
  network: Network,
): Promise<RampOrderRow | null> {
  return db.one<RampOrderRow>(
    'SELECT * FROM ramp_orders WHERE owner_address = $1 AND reference_id = $2 AND network = $3',
    [ownerAddress, referenceId, network],
  )
}

export async function createRampOrderIdempotent(
  db: Queryable,
  input: CreateRampOrderInput,
): Promise<Replay<RampOrderRow>> {
  const existing = await findRampOrderByReference(
    db,
    input.ownerAddress,
    input.referenceId,
    input.network,
  )
  if (existing !== null) return replayOrConflict(existing, input.requestHash, input.referenceId)

  try {
    const rows = await db.query<RampOrderRow>(
      `INSERT INTO ramp_orders
         (owner_address, gaian_order_id, quote_id, direction, payout_country, payout_bank_code,
          payout_account_number, payout_beneficiary_name, status, status_label, fiat_amount,
          fiat_currency, settlement_amount, settlement_currency, deposit_address, memo,
          encoded_transaction, expires_at, reference_id, request_hash, network)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)
       RETURNING *`,
      [
        input.ownerAddress,
        input.gaianOrderId,
        input.quoteId,
        input.direction,
        input.payout?.country ?? null,
        input.payout?.bankCode ?? null,
        input.payout?.accountNumber ?? null,
        input.payout?.beneficiaryName ?? null,
        input.status,
        input.statusLabel ?? null,
        input.fiatAmount,
        input.fiatCurrency,
        input.settlementAmount,
        input.settlementCurrency,
        input.depositAddress,
        input.memo ?? null,
        input.encodedTransaction ?? null,
        input.expiresAt ?? null,
        input.referenceId,
        input.requestHash,
        input.network,
      ],
    )
    return { record: rows[0]!, replayed: false }
  } catch (error) {
    if (!isUniqueViolation(error, 'ramp_orders_owner_network_reference_key')) throw error
    const raced = await findRampOrderByReference(
      db,
      input.ownerAddress,
      input.referenceId,
      input.network,
    )
    if (raced === null) throw error
    return replayOrConflict(raced, input.requestHash, input.referenceId)
  }
}

export async function findRampOrderForOwner(
  db: Queryable,
  id: string,
  ownerAddress: string,
  network: Network,
): Promise<RampOrderRow | null> {
  return db.one<RampOrderRow>(
    'SELECT * FROM ramp_orders WHERE id = $1 AND owner_address = $2 AND network = $3',
    [id, ownerAddress, network],
  )
}

export interface ListRampOrdersInput {
  ownerAddress: string
  network: Network
  limit: number
  direction?: RampDirection
  /** Exclusive upper bound on `(created_at, id)`: the last row of the previous page. */
  before?: { cursorAt: string; id: string }
}

/**
 * `cursor_at` is the row's timestamp as text at full precision. A JS Date holds
 * milliseconds and the column holds microseconds, so encoding a Date as the
 * cursor silently drops digits: rows sharing a millisecond then fall on the
 * wrong side of the bound and one page skips what the next should show.
 */
export type RampOrderPageRow = RampOrderRow & { cursor_at: string }

/**
 * Keyset pagination, not OFFSET. Orders are written continuously, and a row
 * landing between two OFFSET queries shifts the page boundary so the client sees
 * one order twice and misses another.
 */
export async function listRampOrdersForOwner(
  db: Queryable,
  input: ListRampOrdersInput,
): Promise<RampOrderPageRow[]> {
  return db.query<RampOrderPageRow>(
    `SELECT *,
            to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
       FROM ramp_orders
      WHERE owner_address = $1
        AND network = $2
        AND ($3::text IS NULL OR direction = $3)
        AND ($4::timestamptz IS NULL OR (created_at, id) < ($4::timestamptz, $5::uuid))
      ORDER BY created_at DESC, id DESC
      LIMIT $6`,
    [
      input.ownerAddress,
      input.network,
      input.direction ?? null,
      input.before?.cursorAt ?? null,
      input.before?.id ?? null,
      input.limit,
    ],
  )
}

/** Gaian is authoritative; this caches the last observed state for the UI. */
export async function updateRampOrderStatus(
  db: Queryable,
  input: { gaianOrderId: string; status: string; statusLabel?: string | null; txHash?: string | null },
): Promise<RampOrderRow | null> {
  const rows = await db.query<RampOrderRow>(
    `UPDATE ramp_orders
        SET status = $2,
            status_label = COALESCE($3, status_label),
            tx_hash = COALESCE($4, tx_hash)
      WHERE gaian_order_id = $1
      RETURNING *`,
    [input.gaianOrderId, input.status, input.statusLabel ?? null, input.txHash ?? null],
  )
  return rows[0] ?? null
}

export interface CreateRampQuoteInput {
  ownerAddress: string
  network: Network
  quoteId: string
  direction: RampDirection
  payout?: RampPayout | null
  fiatAmount: string
  fiatCurrency: string
  settlementAmount: string
  settlementCurrency: string
  exchangeRate: string
  expiresAt: Date
}

export async function createRampQuote(
  db: Queryable,
  input: CreateRampQuoteInput,
): Promise<RampQuoteRow> {
  const rows = await db.query<RampQuoteRow>(
    `INSERT INTO ramp_quotes
       (owner_address, quote_id, direction, payout_country, payout_bank_code,
        payout_account_number, payout_beneficiary_name, fiat_amount, fiat_currency,
        settlement_amount, settlement_currency, exchange_rate, expires_at, network)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
     RETURNING *`,
    [
      input.ownerAddress,
      input.quoteId,
      input.direction,
      input.payout?.country ?? null,
      input.payout?.bankCode ?? null,
      input.payout?.accountNumber ?? null,
      input.payout?.beneficiaryName ?? null,
      input.fiatAmount,
      input.fiatCurrency,
      input.settlementAmount,
      input.settlementCurrency,
      input.exchangeRate,
      input.expiresAt,
      input.network,
    ],
  )
  return rows[0]!
}

/** Scoped by owner: a quote id is not a capability, so it cannot be spent by anyone else. */
export async function findRampQuote(
  db: Queryable,
  quoteId: string,
  ownerAddress: string,
  network: Network,
): Promise<RampQuoteRow | null> {
  return db.one<RampQuoteRow>(
    'SELECT * FROM ramp_quotes WHERE quote_id = $1 AND owner_address = $2 AND network = $3',
    [quoteId, ownerAddress, network],
  )
}
