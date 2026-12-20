import type { Queryable } from '../client.ts'
import type { WalletCeilingRow } from '../types.ts'
import type { CeilingSpec } from '../../wallets/policy.ts'

export type CeilingState = 'requested' | 'pending_approval' | 'active' | 'failed'

export interface UpsertCeilingInput {
  walletId: string
  policyId: string | null
  policyName: string
  approvalRequestId: string | null
  state: CeilingState
  spec: CeilingSpec
  lastError?: string | null
}

/**
 * The row is the source of truth for what we asked for; the vendor is the source
 * of truth for whether it is in force. Writing both here keeps a re-request
 * idempotent: the same wallet with the same spec produces the same row.
 */
export async function upsertCeiling(db: Queryable, input: UpsertCeilingInput): Promise<WalletCeilingRow> {
  const rows = await db.query<WalletCeilingRow>(
    `INSERT INTO wallet_ceilings
       (wallet_id, policy_id, policy_name, approval_request_id, state,
        per_transaction_usd, daily_usd, hourly_count, assets, auto_approve_key_id,
        last_error, last_checked_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, now())
     ON CONFLICT (wallet_id) DO UPDATE SET
       policy_id = EXCLUDED.policy_id,
       policy_name = EXCLUDED.policy_name,
       approval_request_id = COALESCE(EXCLUDED.approval_request_id, wallet_ceilings.approval_request_id),
       state = EXCLUDED.state,
       per_transaction_usd = EXCLUDED.per_transaction_usd,
       daily_usd = EXCLUDED.daily_usd,
       hourly_count = EXCLUDED.hourly_count,
       assets = EXCLUDED.assets,
       auto_approve_key_id = EXCLUDED.auto_approve_key_id,
       last_error = EXCLUDED.last_error,
       last_checked_at = now(),
       updated_at = now()
     RETURNING *`,
    [
      input.walletId,
      input.policyId,
      input.policyName,
      input.approvalRequestId,
      input.state,
      input.spec.perTransactionUsd,
      input.spec.dailyUsd,
      input.spec.hourlyCount,
      JSON.stringify(input.spec.assets),
      input.spec.autoApproveKeyId,
      input.lastError ?? null,
    ],
  )
  return rows[0]!
}

export async function findCeiling(db: Queryable, walletId: string): Promise<WalletCeilingRow | null> {
  return db.one<WalletCeilingRow>('SELECT * FROM wallet_ceilings WHERE wallet_id = $1', [walletId])
}

export async function findCeilingsForWallets(
  db: Queryable,
  walletIds: readonly string[],
): Promise<WalletCeilingRow[]> {
  if (walletIds.length === 0) return []
  return db.query<WalletCeilingRow>('SELECT * FROM wallet_ceilings WHERE wallet_id = ANY($1::uuid[])', [
    walletIds,
  ])
}

export async function listCeilingsByState(
  db: Queryable,
  states: readonly CeilingState[],
  limit: number,
): Promise<WalletCeilingRow[]> {
  return db.query<WalletCeilingRow>(
    'SELECT * FROM wallet_ceilings WHERE state = ANY($1::text[]) ORDER BY updated_at ASC LIMIT $2',
    [states, limit],
  )
}
