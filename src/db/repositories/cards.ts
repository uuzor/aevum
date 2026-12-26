import type { Queryable } from '../client.ts'
import type {
  AgentCardRow,
  AgentCardState,
  CardAgentRow,
  CardAgentState,
  CardChargeRow,
  CardChargeState,
} from '../types.ts'

export interface InsertCardInput {
  accountId: string
  ownerAddress: string
  label: string
  assetCode: string
  assetIssuer: string | null
  assetContract: string
}

export async function insertCard(db: Queryable, input: InsertCardInput): Promise<AgentCardRow> {
  const rows = await db.query<AgentCardRow>(
    `INSERT INTO agent_cards (account_id, owner_address, label, asset_code, asset_issuer, asset_contract)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [input.accountId, input.ownerAddress, input.label, input.assetCode, input.assetIssuer, input.assetContract],
  )
  return rows[0]!
}

export async function findCard(db: Queryable, accountId: string, cardId: string): Promise<AgentCardRow | null> {
  const rows = await db.query<AgentCardRow>('SELECT * FROM agent_cards WHERE account_id = $1 AND id = $2', [
    accountId,
    cardId,
  ])
  return rows[0] ?? null
}

export async function findCardById(db: Queryable, cardId: string): Promise<AgentCardRow | null> {
  const rows = await db.query<AgentCardRow>('SELECT * FROM agent_cards WHERE id = $1', [cardId])
  return rows[0] ?? null
}

export async function listCards(db: Queryable, accountId: string): Promise<AgentCardRow[]> {
  return db.query<AgentCardRow>('SELECT * FROM agent_cards WHERE account_id = $1 ORDER BY created_at DESC', [
    accountId,
  ])
}

export interface DeployCardInput {
  smartAccount: string
  credentialId: string
  wasmHash: string
}

export async function markCardDeployed(db: Queryable, cardId: string, input: DeployCardInput): Promise<AgentCardRow> {
  const rows = await db.query<AgentCardRow>(
    `UPDATE agent_cards
        SET smart_account = $2, credential_id = $3, account_wasm_hash = $4, state = 'active', updated_at = now()
      WHERE id = $1
      RETURNING *`,
    [cardId, input.smartAccount, input.credentialId, input.wasmHash],
  )
  return rows[0]!
}

export async function setCardState(
  db: Queryable,
  cardId: string,
  state: AgentCardState,
  lastError: string | null = null,
): Promise<AgentCardRow> {
  const rows = await db.query<AgentCardRow>(
    `UPDATE agent_cards SET state = $2, last_error = $3, updated_at = now() WHERE id = $1 RETURNING *`,
    [cardId, state, lastError],
  )
  return rows[0]!
}

export interface InsertAgentInput {
  cardId: string
  label: string
  address: string
  publicKey: string
  keyHash: string
  sealedSecret: string | null
  limitAmount: string
  periodLedgers: number
  policyAddress: string
}

export async function insertAgent(db: Queryable, input: InsertAgentInput): Promise<CardAgentRow> {
  const rows = await db.query<CardAgentRow>(
    `INSERT INTO card_agents
       (card_id, label, address, public_key, key_hash, sealed_secret, limit_amount, period_ledgers, policy_address)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING *`,
    [
      input.cardId,
      input.label,
      input.address,
      input.publicKey,
      input.keyHash,
      input.sealedSecret,
      input.limitAmount,
      input.periodLedgers,
      input.policyAddress,
    ],
  )
  return rows[0]!
}

export async function listAgents(db: Queryable, cardId: string): Promise<CardAgentRow[]> {
  return db.query<CardAgentRow>('SELECT * FROM card_agents WHERE card_id = $1 ORDER BY created_at DESC', [cardId])
}

export async function findAgent(db: Queryable, cardId: string, agentId: string): Promise<CardAgentRow | null> {
  const rows = await db.query<CardAgentRow>('SELECT * FROM card_agents WHERE card_id = $1 AND id = $2', [
    cardId,
    agentId,
  ])
  return rows[0] ?? null
}

/** The agent door: the secret is the lookup, so its hash is the only index needed. */
export async function findAgentByKeyHash(
  db: Queryable,
  keyHash: string,
): Promise<{ agent: CardAgentRow; card: AgentCardRow } | null> {
  const rows = await db.query<CardAgentRow & { card: AgentCardRow }>(
    `SELECT a.*, to_jsonb(c.*) AS card
       FROM card_agents a
       JOIN agent_cards c ON c.id = a.card_id
      WHERE a.key_hash = $1`,
    [keyHash],
  )
  const row = rows[0]
  if (row === undefined) return null
  const { card, ...agent } = row
  return { agent: agent as CardAgentRow, card }
}

export async function markAgentRule(db: Queryable, agentId: string, ruleId: number): Promise<CardAgentRow> {
  const rows = await db.query<CardAgentRow>(
    `UPDATE card_agents SET rule_id = $2, state = 'active', updated_at = now() WHERE id = $1 RETURNING *`,
    [agentId, ruleId],
  )
  return rows[0]!
}

export async function setAgentState(db: Queryable, agentId: string, state: CardAgentState): Promise<CardAgentRow> {
  const rows = await db.query<CardAgentRow>(
    `UPDATE card_agents SET state = $2, updated_at = now() WHERE id = $1 RETURNING *`,
    [agentId, state],
  )
  return rows[0]!
}

export interface InsertChargeInput {
  cardId: string
  agentId: string
  idempotencyKey: string
  amount: string
  destination: string
  memo: string | null
}

export async function insertCharge(db: Queryable, input: InsertChargeInput): Promise<CardChargeRow> {
  const rows = await db.query<CardChargeRow>(
    `INSERT INTO card_charges (card_id, agent_id, idempotency_key, amount, destination, memo, state)
     VALUES ($1, $2, $3, $4, $5, $6, 'pending')
     RETURNING *`,
    [input.cardId, input.agentId, input.idempotencyKey, input.amount, input.destination, input.memo],
  )
  return rows[0]!
}

export async function findChargeByKey(
  db: Queryable,
  cardId: string,
  idempotencyKey: string,
): Promise<CardChargeRow | null> {
  const rows = await db.query<CardChargeRow>('SELECT * FROM card_charges WHERE card_id = $1 AND idempotency_key = $2', [
    cardId,
    idempotencyKey,
  ])
  return rows[0] ?? null
}

export interface FinishChargeInput {
  state: CardChargeState
  txHash: string | null
  refusalCode: string | null
  note: string | null
}

export async function finishCharge(db: Queryable, chargeId: string, input: FinishChargeInput): Promise<CardChargeRow> {
  const rows = await db.query<CardChargeRow>(
    `UPDATE card_charges SET state = $2, tx_hash = $3, refusal_code = $4, note = $5 WHERE id = $1 RETURNING *`,
    [chargeId, input.state, input.txHash, input.refusalCode, input.note],
  )
  return rows[0]!
}

export async function listCharges(db: Queryable, cardId: string, limit = 50): Promise<CardChargeRow[]> {
  return db.query<CardChargeRow>('SELECT * FROM card_charges WHERE card_id = $1 ORDER BY created_at DESC LIMIT $2', [
    cardId,
    limit,
  ])
}

export async function listAgentCharges(db: Queryable, agentId: string, limit = 25): Promise<CardChargeRow[]> {
  return db.query<CardChargeRow>(
    'SELECT * FROM card_charges WHERE agent_id = $1 ORDER BY created_at DESC LIMIT $2',
    [agentId, limit],
  )
}

/**
 * What this agent has settled recently, for the shop window that shows
 * "3.20 of 5.00 today". The contract is the authority; this never decides.
 */
export async function settledSince(db: Queryable, agentId: string, since: Date): Promise<string> {
  const rows = await db.query<{ total: string }>(
    `SELECT COALESCE(SUM(amount), 0)::text AS total
       FROM card_charges
      WHERE agent_id = $1 AND state = 'settled' AND created_at >= $2`,
    [agentId, since],
  )
  return rows[0]?.total ?? '0'
}
