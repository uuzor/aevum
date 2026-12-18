import type { Network } from '../../network.ts'
import type { Queryable } from '../client.ts'
import { isUniqueViolation } from '../errors.ts'
import type { WithdrawalRow } from '../types.ts'
import { replayOrConflict, type Replay } from './idempotency.ts'

export interface CreateWithdrawalInput {
  ownerAddress: string
  network: Network
  walletId: string
  /** Null while the submission is in flight. */
  fystackId: string | null
  status: string
  amount: string
  assetId: string
  recipientAddress: string
  referenceId: string
  requestHash: string
  assetSymbol?: string | null
  autoApproved?: boolean
  policyBypassed?: boolean
  txHash?: string | null
  errorReason?: string | null
}

export async function findWithdrawalByReference(
  db: Queryable,
  ownerAddress: string,
  referenceId: string,
  network: Network,
): Promise<WithdrawalRow | null> {
  return db.one<WithdrawalRow>(
    'SELECT * FROM withdrawals WHERE owner_address = $1 AND reference_id = $2 AND network = $3',
    [ownerAddress, referenceId, network],
  )
}

export async function createWithdrawalIdempotent(
  db: Queryable,
  input: CreateWithdrawalInput,
): Promise<Replay<WithdrawalRow>> {
  const existing = await findWithdrawalByReference(
    db,
    input.ownerAddress,
    input.referenceId,
    input.network,
  )
  if (existing !== null) return replayOrConflict(existing, input.requestHash, input.referenceId)

  try {
    const rows = await db.query<WithdrawalRow>(
      `INSERT INTO withdrawals
         (owner_address, wallet_id, fystack_id, status, amount, asset_id, asset_symbol,
          recipient_address, auto_approved, policy_bypassed, tx_hash, error_reason,
          reference_id, request_hash, network)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
       RETURNING *`,
      [
        input.ownerAddress,
        input.walletId,
        input.fystackId,
        input.status,
        input.amount,
        input.assetId,
        input.assetSymbol ?? null,
        input.recipientAddress,
        input.autoApproved ?? false,
        input.policyBypassed ?? false,
        input.txHash ?? null,
        input.errorReason ?? null,
        input.referenceId,
        input.requestHash,
        input.network,
      ],
    )
    return { record: rows[0]!, replayed: false }
  } catch (error) {
    if (!isUniqueViolation(error, 'withdrawals_owner_network_reference_key')) throw error
    const raced = await findWithdrawalByReference(
      db,
      input.ownerAddress,
      input.referenceId,
      input.network,
    )
    if (raced === null) throw error
    return replayOrConflict(raced, input.requestHash, input.referenceId)
  }
}

export async function findWithdrawalForOwner(
  db: Queryable,
  id: string,
  ownerAddress: string,
  network: Network,
): Promise<WithdrawalRow | null> {
  return db.one<WithdrawalRow>(
    'SELECT * FROM withdrawals WHERE id = $1 AND owner_address = $2 AND network = $3',
    [id, ownerAddress, network],
  )
}

export async function listWithdrawalsForOwner(
  db: Queryable,
  ownerAddress: string,
  network: Network,
  limit = 50,
): Promise<WithdrawalRow[]> {
  return db.query<WithdrawalRow>(
    'SELECT * FROM withdrawals WHERE owner_address = $1 AND network = $2 ORDER BY created_at DESC LIMIT $3',
    [ownerAddress, network, limit],
  )
}

/**
 * `tx_hash` lags `status` by a few seconds, so a poll that already saw a hash
 * must not have it wiped by a later response that has none.
 */
export async function updateWithdrawalFromProvider(
  db: Queryable,
  input: { fystackId: string; status: string; txHash?: string | null; errorReason?: string | null },
): Promise<WithdrawalRow | null> {
  const rows = await db.query<WithdrawalRow>(
    `UPDATE withdrawals
        SET status = $2,
            tx_hash = COALESCE($3, tx_hash),
            error_reason = COALESCE($4, error_reason)
      WHERE fystack_id = $1
      RETURNING *`,
    [input.fystackId, input.status, input.txHash ?? null, input.errorReason ?? null],
  )
  return rows[0] ?? null
}

/** Feeds the reconciliation poller; terminal rows are never re-read. */
export async function listInflightWithdrawals(
  db: Queryable,
  limit = 100,
): Promise<WithdrawalRow[]> {
  return db.query<WithdrawalRow>(
    `SELECT * FROM withdrawals
      WHERE status IN ('SUBMITTING', 'PENDING_APPROVAL', 'PROCESSING')
      ORDER BY updated_at ASC
      LIMIT $1`,
    [limit],
  )
}

/** Records the provider's answer on a reservation, keyed by our own id. */
export async function updateWithdrawalSubmission(
  db: Queryable,
  input: {
    id: string
    fystackId: string
    status: string
    autoApproved?: boolean
    policyBypassed?: boolean
    txHash?: string | null
    errorReason?: string | null
  },
): Promise<WithdrawalRow | null> {
  const rows = await db.query<WithdrawalRow>(
    `UPDATE withdrawals
        SET fystack_id = $2,
            status = $3,
            auto_approved = $4,
            policy_bypassed = $5,
            tx_hash = COALESCE($6, tx_hash),
            error_reason = COALESCE($7, error_reason)
      WHERE id = $1
      RETURNING *`,
    [
      input.id,
      input.fystackId,
      input.status,
      input.autoApproved ?? false,
      input.policyBypassed ?? false,
      input.txHash ?? null,
      input.errorReason ?? null,
    ],
  )
  return rows[0] ?? null
}

/**
 * The row is kept, never deleted. If the request died on the way to the vendor
 * we cannot prove no payout was queued, so the key must stay spent: a retry
 * needs a new one, which is a deliberate act rather than an automatic double-send.
 */
export async function failWithdrawalSubmission(
  db: Queryable,
  input: { id: string; errorReason: string },
): Promise<WithdrawalRow | null> {
  const rows = await db.query<WithdrawalRow>(
    `UPDATE withdrawals
        SET status = 'FAILED', error_reason = $2
      WHERE id = $1
      RETURNING *`,
    [input.id, input.errorReason],
  )
  return rows[0] ?? null
}
