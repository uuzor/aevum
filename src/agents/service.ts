import type { Database } from '../db/client.ts'
import {
  findAgentKey,
  listAgentKeys,
  upsertAgentKey,
  type AgentState,
} from '../db/repositories/agents.ts'
import type { AgentKeyRow } from '../db/types.ts'
import { IntegrationError } from '../integrations/errors.ts'
import type { FystackClient } from '../integrations/fystack.ts'
import { isPolicyText } from '../wallets/policy.ts'
import { AccountError } from '../accounts/errors.ts'

/**
 * An agent is a key, not a person. It has no workspace role, cannot sign in and
 * cannot be a member, so its budget cannot be expressed with the role machinery
 * that governs members.
 *
 * What it can have is a policy pinned to its key id: the custody layer then
 * enforces the budget before signing, which is the only place a budget survives
 * an agent that has been talked into misbehaving. Our own code is not in that
 * path.
 */
export interface AgentBudgetSpec {
  /** The vendor key id, as it appears in `principal.api_key_id`. */
  keyId: string
  perTransactionUsd: number
  dailyUsd: number
  assets: string[]
}

export interface AgentRule {
  effect: 'ALLOW' | 'DENY'
  condition: string
  description: string
}

/**
 * Every rule is pinned to `initiator_type == "api_key"` *and* the key id.
 *
 * The pin matters twice: `principal.api_key_id` is empty for a web session, and
 * an API key has no role, so a rule keyed on `principal.role` silently never
 * fires for the very principal it was written for.
 */
export function buildAgentRules(spec: AgentBudgetSpec): AgentRule[] {
  const principal = `principal.initiator_type == "api_key" && principal.api_key_id in ["${sanitizeKey(spec.keyId)}"]`
  const rules: AgentRule[] = [
    {
      effect: 'DENY',
      condition: `${principal} && withdrawal.value_usd > ${spec.perTransactionUsd}`,
      description: `agent may not exceed ${spec.perTransactionUsd} USD in one payout`,
    },
    {
      effect: 'DENY',
      condition: `${principal} && workspace.initiator_projected_outflow_24h + withdrawal.value_usd > ${spec.dailyUsd}`,
      description: `agent may not exceed ${spec.dailyUsd} USD in a rolling day`,
    },
  ]

  if (spec.assets.length > 0) {
    const quoted = spec.assets.map((asset) => `'${asset.replace(/'/g, '')}'`).join(', ')
    rules.push({
      effect: 'DENY',
      condition: `${principal} && withdrawal.asset_symbol not in [${quoted}]`,
      description: `agent may only spend ${spec.assets.join(', ')}`,
    })
  }

  return rules
}

export function agentPolicyName(spec: AgentBudgetSpec): string {
  const short = spec.keyId.replace(/-/g, '').slice(0, 8)
  const assets = [...spec.assets].sort().join('-') || 'none'
  return `aevum-agent-${short}-${spec.perTransactionUsd}-${spec.dailyUsd}-${assets}`
}

export interface AgentBudgetView {
  id: string
  label: string
  keyId: string
  walletId: string | null
  perTransactionUsd: string
  dailyUsd: string
  assets: string[]
  policyId: string | null
  policyName: string
  state: AgentState
  /** True only when the vendor reports the policy active. */
  enforced: boolean
  lastError: string | null
}

export interface AgentBudgetService {
  create(
    actor: string,
    accountId: string,
    input: { label: string; keyId: string; walletId?: string } & Omit<AgentBudgetSpec, 'keyId'>,
  ): Promise<AgentBudgetView>
  list(actor: string, accountId: string): Promise<AgentBudgetView[]>
  reconcile(actor: string, accountId: string, id: string): Promise<AgentBudgetView>
}

export interface AgentBudgetDeps {
  db: Database
  fystack: FystackClient
  approvalGroupId?: string
}

export function createAgentBudgetService(deps: AgentBudgetDeps): AgentBudgetService {
  const { db, fystack } = deps
  let groupId: string | null = deps.approvalGroupId ?? null

  async function approvalGroupId(): Promise<string> {
    if (groupId !== null) return groupId
    const policies = await fystack.listPolicies()
    const found = policies.find((policy) => policy.approval_group_id !== '')
    if (found === undefined) {
      throw new AccountError('FORBIDDEN', 'no approval group: create one in the Fystack dashboard')
    }
    groupId = found.approval_group_id
    return groupId
  }

  function toView(row: AgentKeyRow): AgentBudgetView {
    return {
      id: row.id,
      label: row.label,
      keyId: row.fystack_key_id,
      walletId: row.wallet_id,
      perTransactionUsd: row.per_transaction_usd,
      dailyUsd: row.daily_usd,
      assets: row.assets,
      policyId: row.policy_id,
      policyName: row.policy_name,
      state: row.state,
      enforced: row.state === 'active',
      lastError: row.last_error,
    }
  }

  return {
    async create(_actor, accountId, input) {
      const spec: AgentBudgetSpec = {
        keyId: input.keyId,
        perTransactionUsd: input.perTransactionUsd,
        dailyUsd: input.dailyUsd,
        assets: input.assets,
      }
      if (spec.perTransactionUsd > spec.dailyUsd) {
        throw new AccountError('INVALID_LIMITS', 'the per-payout budget cannot exceed the daily budget')
      }

      const rules = buildAgentRules(spec)
      const name = agentPolicyName(spec)

      // Same charset rule as every other policy string: a bad name fails the
      // create with a bare 2407, so refuse it here with a reason instead.
      for (const text of [name, ...rules.map((rule) => rule.description)]) {
        if (!isPolicyText(text)) {
          throw new AccountError('INVALID_LIMITS', `policy text outside the vendor charset: ${text}`)
        }
      }

      let policyId: string | null = null
      let state: AgentState = 'requested'
      let lastError: string | null = null

      try {
        for (const rule of rules) {
          const valid = await fystack.validateRule({
            triggerAction: 'withdrawal.create',
            condition: rule.condition,
            effect: rule.effect,
          })
          if (!valid) throw new Error(`vendor rejected rule: ${rule.condition}`)
        }

        const existing = (await fystack.listPolicies()).find((policy) => policy.name === name)
        if (existing === undefined) {
          const created = await fystack.createPolicy({
            name,
            description: `Aevum agent budget for ${input.label}`,
            approvalGroupId: await approvalGroupId(),
            rules: rules.map((rule) => ({
              triggerAction: 'withdrawal.create',
              condition: rule.condition,
              effect: rule.effect,
              description: rule.description,
            })),
          })
          policyId = created.policyId
          state = created.pendingApproval ? 'pending_approval' : 'active'
        } else {
          policyId = existing.id
          state = existing.status === 'active' ? 'active' : 'pending_approval'
        }
      } catch (error) {
        state = 'failed'
        lastError =
          error instanceof IntegrationError || error instanceof Error ? error.message : 'agent policy failed'
      }

      const row = await upsertAgentKey(db, {
        accountId,
        keyId: spec.keyId,
        label: input.label,
        walletId: input.walletId ?? null,
        perTransactionUsd: spec.perTransactionUsd,
        dailyUsd: spec.dailyUsd,
        assets: spec.assets,
        policyId,
        policyName: name,
        state,
        lastError,
      })
      return toView(row)
    },

    async list(_actor, accountId) {
      return (await listAgentKeys(db, accountId)).map(toView)
    },

    async reconcile(_actor, accountId, id) {
      const row = await findAgentKey(db, accountId, id)
      if (row === null) throw new AccountError('MEMBER_NOT_FOUND', 'agent not found')
      if (row.policy_id === null) return toView(row)

      try {
        const policy = await fystack.getPolicy(row.policy_id)
        const next: AgentState =
          policy.status === 'active' ? 'active' : policy.status === 'disabled' ? 'failed' : 'pending_approval'
        const updated = await upsertAgentKey(db, {
          accountId,
          keyId: row.fystack_key_id,
          label: row.label,
          walletId: row.wallet_id,
          perTransactionUsd: Number(row.per_transaction_usd),
          dailyUsd: Number(row.daily_usd),
          assets: row.assets,
          policyId: row.policy_id,
          policyName: row.policy_name,
          state: next,
          lastError: policy.status === 'disabled' ? 'policy disabled at the vendor' : null,
        })
        return toView(updated)
      } catch {
        return toView(row)
      }
    },
  }
}

/** A key id lands inside a condition string, so only id-shaped characters pass. */
function sanitizeKey(keyId: string): string {
  const cleaned = keyId.replace(/[^A-Za-z0-9-]/g, '')
  if (cleaned !== keyId || cleaned === '') {
    throw new AccountError('INVALID_LIMITS', 'keyId must be a vendor key id (alphanumerics and dashes)')
  }
  return cleaned
}
