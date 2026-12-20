import type { Queryable } from '../client.ts'
import type { AgentKeyRow } from '../types.ts'

export type AgentState = 'requested' | 'pending_approval' | 'active' | 'failed'

export interface UpsertAgentKeyInput {
  accountId: string
  keyId: string
  label: string
  walletId: string | null
  perTransactionUsd: number
  dailyUsd: number
  assets: string[]
  policyId: string | null
  policyName: string
  state: AgentState
  lastError: string | null
}

/**
 * One budget per key, so the key id is the conflict target: re-issuing a budget
 * for the same key updates the row instead of creating a second policy that
 * would compete with the first.
 */
export async function upsertAgentKey(db: Queryable, input: UpsertAgentKeyInput): Promise<AgentKeyRow> {
  const rows = await db.query<AgentKeyRow>(
    `INSERT INTO agent_keys
       (account_id, fystack_key_id, label, wallet_id, per_transaction_usd, daily_usd, assets,
        policy_id, policy_name, state, last_error)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11)
     ON CONFLICT (account_id, fystack_key_id) DO UPDATE SET
       label = EXCLUDED.label,
       wallet_id = EXCLUDED.wallet_id,
       per_transaction_usd = EXCLUDED.per_transaction_usd,
       daily_usd = EXCLUDED.daily_usd,
       assets = EXCLUDED.assets,
       policy_id = COALESCE(EXCLUDED.policy_id, agent_keys.policy_id),
       policy_name = EXCLUDED.policy_name,
       state = EXCLUDED.state,
       last_error = EXCLUDED.last_error,
       updated_at = now()
     RETURNING *`,
    [
      input.accountId,
      input.keyId,
      input.label,
      input.walletId,
      input.perTransactionUsd,
      input.dailyUsd,
      JSON.stringify(input.assets),
      input.policyId,
      input.policyName,
      input.state,
      input.lastError,
    ],
  )
  return rows[0]!
}

export async function listAgentKeys(db: Queryable, accountId: string): Promise<AgentKeyRow[]> {
  return db.query<AgentKeyRow>(
    'SELECT * FROM agent_keys WHERE account_id = $1 ORDER BY created_at DESC',
    [accountId],
  )
}

export async function findAgentKey(db: Queryable, accountId: string, id: string): Promise<AgentKeyRow | null> {
  return db.one<AgentKeyRow>('SELECT * FROM agent_keys WHERE account_id = $1 AND id = $2', [accountId, id])
}
