import type { Queryable } from '../client.ts'
import type { PayoutRequestRow, PayoutRequestState } from '../types.ts'

const COLUMNS = `
  id, account_id, wallet_id, requested_by, asset_id, asset_symbol, amount, amount_usd,
  recipient_address, memo, network, idempotency_key, state, required_approvals,
  decided_by, decided_at, reason, withdrawal_id, expires_at, created_at, updated_at
`

export async function createPayoutRequest(
  db: Queryable,
  input: {
    accountId: string
    walletId: string
    requestedBy: string
    assetId: string
    assetSymbol: string
    amount: string
    amountUsd: number
    recipientAddress: string
    memo: string | null
    network: string
    idempotencyKey: string
    requiredApprovals: number
    /** Why this needed approval. Null for a request opened by hand. */
    reason?: string | null
    expiresAt: Date
  },
): Promise<PayoutRequestRow> {
  const rows = await db.query<PayoutRequestRow>(
    `INSERT INTO payout_requests (
       account_id, wallet_id, requested_by, asset_id, asset_symbol, amount, amount_usd,
       recipient_address, memo, network, idempotency_key, required_approvals, reason, expires_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
     RETURNING ${COLUMNS}`,
    [
      input.accountId,
      input.walletId,
      input.requestedBy,
      input.assetId,
      input.assetSymbol,
      input.amount,
      input.amountUsd,
      input.recipientAddress,
      input.memo,
      input.network,
      input.idempotencyKey,
      input.requiredApprovals,
      input.reason ?? null,
      input.expiresAt,
    ],
  )
  return rows[0]!
}

export async function findPayoutRequest(db: Queryable, id: string): Promise<PayoutRequestRow | null> {
  const rows = await db.query<PayoutRequestRow>(
    `SELECT ${COLUMNS} FROM payout_requests WHERE id = $1`,
    [id],
  )
  return rows[0] ?? null
}

export async function findPayoutRequestByKey(
  db: Queryable,
  accountId: string,
  idempotencyKey: string,
): Promise<PayoutRequestRow | null> {
  const rows = await db.query<PayoutRequestRow>(
    `SELECT ${COLUMNS} FROM payout_requests WHERE account_id = $1 AND idempotency_key = $2`,
    [accountId, idempotencyKey],
  )
  return rows[0] ?? null
}

export async function listPayoutRequests(
  db: Queryable,
  accountId: string,
  opts: { state?: PayoutRequestState; limit?: number } = {},
): Promise<PayoutRequestRow[]> {
  const limit = opts.limit ?? 50
  if (opts.state === undefined) {
    return db.query<PayoutRequestRow>(
      `SELECT ${COLUMNS} FROM payout_requests
        WHERE account_id = $1 ORDER BY created_at DESC LIMIT $2`,
      [accountId, limit],
    )
  }
  return db.query<PayoutRequestRow>(
    `SELECT ${COLUMNS} FROM payout_requests
      WHERE account_id = $1 AND state = $2 ORDER BY created_at DESC LIMIT $3`,
    [accountId, opts.state, limit],
  )
}

/** Idempotent: a second yes from the same person is not a second approval. */
export async function recordApproval(
  db: Queryable,
  requestId: string,
  approver: string,
): Promise<number> {
  await db.query(
    `INSERT INTO payout_request_approvals (request_id, approver) VALUES ($1, $2)
     ON CONFLICT (request_id, approver) DO NOTHING`,
    [requestId, approver],
  )
  const row = await db.one<{ count: string }>(
    `SELECT count(*)::text AS count FROM payout_request_approvals WHERE request_id = $1`,
    [requestId],
  )
  return Number(row?.count ?? '0')
}

export async function listApprovals(db: Queryable, requestId: string): Promise<string[]> {
  const rows = await db.query<{ approver: string }>(
    `SELECT approver FROM payout_request_approvals WHERE request_id = $1 ORDER BY created_at`,
    [requestId],
  )
  return rows.map((row) => row.approver)
}

export async function setPayoutRequestState(
  db: Queryable,
  input: {
    id: string
    state: PayoutRequestState
    decidedBy?: string | null
    reason?: string | null
    withdrawalId?: string | null
  },
): Promise<PayoutRequestRow | null> {
  const rows = await db.query<PayoutRequestRow>(
    `UPDATE payout_requests
        SET state = $2,
            decided_by = COALESCE($3, decided_by),
            decided_at = CASE WHEN $2 = 'pending' THEN decided_at ELSE now() END,
            reason = $4,
            withdrawal_id = COALESCE($5, withdrawal_id),
            updated_at = now()
      WHERE id = $1
      RETURNING ${COLUMNS}`,
    [input.id, input.state, input.decidedBy ?? null, input.reason ?? null, input.withdrawalId ?? null],
  )
  return rows[0] ?? null
}

/**
 * Pending requests past their expiry become `expired`, which is terminal. Without
 * this a request approved a week later would execute at a price nobody agreed to.
 */
export async function expireStalePayoutRequests(db: Queryable): Promise<PayoutRequestRow[]> {
  return db.query<PayoutRequestRow>(
    `UPDATE payout_requests
        SET state = 'expired', reason = 'expired before anyone decided', updated_at = now()
      WHERE state = 'pending' AND expires_at < now()
      RETURNING ${COLUMNS}`,
  )
}
