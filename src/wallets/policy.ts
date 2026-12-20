import type { Database } from '../db/client.ts'
import {
  findCeiling,
  listCeilingsByState,
  upsertCeiling,
  type CeilingState,
} from '../db/repositories/ceilings.ts'
import type { WalletCeilingRow } from '../db/types.ts'
import { IntegrationError } from '../integrations/errors.ts'
import type { FystackClient } from '../integrations/fystack.ts'
import { WalletError } from './errors.ts'

/**
 * The hard ceiling a wallet's payouts are held under at the custody layer.
 *
 * This is not the product limit. The product limit is what our app chooses to
 * allow; this is the number our app cannot exceed even if it is wrong, because
 * the vendor evaluates it before signing. Per Fystack's own guidance the ceiling
 * should sit at or just above the product limit, so the worst case for a
 * compromised API key equals the worst case for a compromised app.
 */
export interface CeilingSpec {
  perTransactionUsd: number
  dailyUsd: number
  hourlyCount: number
  assets: string[]
  /**
   * The vendor key allowed to auto-approve under the ceiling. Without it the
   * policy is DENY-only: every payout stops for a human. We never emit an ALLOW
   * we cannot pin to one key, because ALLOW bypasses approval entirely.
   */
  autoApproveKeyId: string | null
}

export interface CeilingRule {
  effect: 'ALLOW' | 'DENY'
  condition: string
  description: string
}

export const DEFAULT_CEILING: Omit<CeilingSpec, 'autoApproveKeyId'> = {
  perTransactionUsd: 200,
  dailyUsd: 500,
  hourlyCount: 10,
  assets: ['USDC', 'XLM'],
}

const TRIGGER = 'withdrawal.create'

/**
 * DENY rules first, in the order that fails fastest. `Deny` always wins over
 * `Allow`, so a permissive ALLOW cannot widen what the DENYs refuse.
 *
 * The daily rule adds this withdrawal to the projected outflow instead of
 * comparing the projection alone: a single $400 payment against a $500 cap must
 * be refused even when nothing has moved yet today.
 */
export function buildCeilingRules(spec: CeilingSpec): CeilingRule[] {
  const rules: CeilingRule[] = [
    {
      effect: 'DENY',
      condition: `withdrawal.value_usd > ${spec.perTransactionUsd}`,
      description: `no single payout above ${spec.perTransactionUsd} USD`,
    },
    {
      effect: 'DENY',
      condition: `wallet.projected_outflow_24h + withdrawal.value_usd > ${spec.dailyUsd}`,
      description: `no more than ${spec.dailyUsd} USD in any rolling 24 hours`,
    },
    {
      effect: 'DENY',
      condition: `wallet.withdrawal_count_1h > ${spec.hourlyCount}`,
      description: `no more than ${spec.hourlyCount} payouts an hour`,
    },
  ]

  if (spec.assets.length > 0) {
    const quoted = spec.assets.map((asset) => `'${asset.replace(/'/g, '')}'`).join(', ')
    rules.push({
      effect: 'DENY',
      condition: `withdrawal.asset_symbol not in [${quoted}]`,
      description: `only ${spec.assets.join(', ')} may leave this wallet`,
    })
  }

  if (spec.autoApproveKeyId !== null) {
    rules.push({
      effect: 'ALLOW',
      condition:
        `principal.initiator_type == "api_key"` +
        ` && principal.api_key_id in ["${spec.autoApproveKeyId}"]` +
        ` && withdrawal.value_usd <= ${spec.perTransactionUsd}`,
      description: 'our own key may auto-approve under the per-payout ceiling',
    })
  }

  return rules
}

/**
 * One policy per distinct spec, named after it, so twenty child wallets with the
 * same allowance share one policy and one approval instead of twenty.
 *
 * The vendor accepts only alphanumerics, spaces and `. , ! ? - _` in a name, so
 * assets are joined with a dash: `USDC+XLM` is rejected with a 2407.
 */
export function ceilingPolicyName(spec: CeilingSpec): string {
  const assets = [...spec.assets].sort().join('-') || 'none'
  const auto = spec.autoApproveKeyId === null ? 'manual' : 'auto'
  return `aevum-ceiling-${spec.perTransactionUsd}-${spec.dailyUsd}-${spec.hourlyCount}-${assets}-${auto}`
}

/** Same charset restriction as the name; `$` and `/` are refused. */
export function ceilingDescription(spec: CeilingSpec): string {
  return (
    `Aevum wallet ceiling of ${spec.perTransactionUsd} USD per payout, ` +
    `${spec.dailyUsd} USD per day, ${spec.hourlyCount} payouts an hour`
  )
}

/**
 * Every string a policy carries is charset-validated by the vendor: names,
 * policy descriptions and rule descriptions alike. A `$` in a rule description
 * fails the whole create with a bare 2407, so the check is explicit here.
 */
export const POLICY_TEXT_PATTERN = /^[A-Za-z0-9 .,!?\-_]*$/

export function isPolicyText(value: string): boolean {
  return POLICY_TEXT_PATTERN.test(value)
}

export interface CeilingView {
  walletId: string
  state: CeilingState
  policyId: string | null
  policyName: string
  approvalRequestId: string | null
  /** True only when the vendor reports the policy active and lists this wallet. */
  enforced: boolean
  perTransactionUsd: string
  dailyUsd: string
  hourlyCount: number
  assets: string[]
  lastError: string | null
  lastCheckedAt: string | null
}

export interface CeilingService {
  /** Requests the ceiling and returns its real state, which is usually "not yet". */
  request(walletId: string, spec: CeilingSpec): Promise<CeilingView>
  get(walletId: string): Promise<CeilingView | null>
  /** Re-reads the vendor and advances the row. Safe to call on any state. */
  reconcile(walletId: string): Promise<CeilingView | null>
  /** Advances every row that is not active or failed. Returns how many changed. */
  reconcileOutstanding(limit?: number): Promise<number>
}

export interface CeilingServiceDeps {
  db: Database
  fystack: FystackClient
  /** Dashboard-created approval group. Falls back to the one on an existing policy. */
  approvalGroupId?: string
}

export function createCeilingService(deps: CeilingServiceDeps): CeilingService {
  const { db, fystack } = deps
  let discoveredGroupId: string | null = deps.approvalGroupId ?? null

  /**
   * The approval group is dashboard-only, but every existing policy carries one,
   * so a workspace that has ever had a policy can be driven entirely from code.
   */
  async function approvalGroupId(): Promise<string> {
    if (discoveredGroupId !== null) return discoveredGroupId
    const policies = await fystack.listPolicies()
    const found = policies.find((policy) => policy.approval_group_id !== '')
    if (found === undefined) {
      throw new WalletError(
        'CEILING_UNAVAILABLE',
        'no approval group found: create one in the Fystack dashboard, or set FYSTACK_APPROVAL_GROUP_ID',
      )
    }
    discoveredGroupId = found.approval_group_id
    return discoveredGroupId
  }

  async function findPolicyByName(name: string): Promise<{ id: string; status: string; walletIds: string[] } | null> {
    const policies = await fystack.listPolicies()
    const match = policies.find((policy) => policy.name === name)
    if (match === undefined) return null
    return { id: match.id, status: match.status, walletIds: match.wallet_ids ?? [] }
  }

  function toView(row: WalletCeilingRow): CeilingView {
    return {
      walletId: row.wallet_id,
      state: row.state,
      policyId: row.policy_id,
      policyName: row.policy_name,
      approvalRequestId: row.approval_request_id,
      enforced: row.state === 'active',
      perTransactionUsd: row.per_transaction_usd,
      dailyUsd: row.daily_usd,
      hourlyCount: row.hourly_count,
      assets: row.assets,
      lastError: row.last_error,
      lastCheckedAt: row.last_checked_at?.toISOString() ?? null,
    }
  }

  return {
    async request(walletId, spec) {
      const rules = buildCeilingRules(spec)

      // Validate before creating anything: a rejected rule would otherwise
      // surface as a failed approval request days later.
      for (const rule of rules) {
        const valid = await fystack.validateRule({
          triggerAction: TRIGGER,
          condition: rule.condition,
          effect: rule.effect,
        })
        if (!valid) {
          throw new WalletError('CEILING_UNAVAILABLE', `vendor rejected rule: ${rule.condition}`)
        }
      }

      const name = ceilingPolicyName(spec)

      // A vendor refusal is a state, not an exception: the wallet keeps working
      // with whatever protection it already had, and the row says what failed.
      try {
      let policy = await findPolicyByName(name)
      let approvalRequestId: string | null = null

      if (policy === null) {
        const created = await fystack.createPolicy({
          name,
          description: ceilingDescription(spec),
          approvalGroupId: await approvalGroupId(),
          rules: rules.map((rule) => ({
            triggerAction: TRIGGER,
            condition: rule.condition,
            effect: rule.effect,
            description: rule.description,
          })),
        })
        policy = { id: created.policyId, status: created.status, walletIds: [] }
        approvalRequestId = created.approvalRequestId
      }

      // A policy cannot carry wallets until it is approved, so attaching is a
      // second approval that has to wait for the first. The reconciler drives it.
      let state: CeilingState = 'pending_approval'
      let note: string | null = null
      if (policy.status === 'active') {
        if (policy.walletIds.includes(walletId)) {
          state = 'active'
        } else {
          try {
            const attached = await fystack.attachPolicyToWallets(policy.id, [...policy.walletIds, walletId])
            state = attached.pendingApproval ? 'pending_approval' : 'active'
            note = attached.pendingApproval ? 'attachment queued for approval' : null
          } catch (error) {
            // A wallet minted moments ago can be refused here with "one or more
            // wallets do not exist or do not belong to this workspace" before the
            // vendor indexes it, and a policy already awaiting one change refuses
            // a second. Both are "not yet", not "never": leave the ceiling
            // pending so the reconciler retries instead of declaring it failed.
            state = 'pending_approval'
            note = `attachment pending: ${error instanceof Error ? error.message : 'vendor refused'}`
          }
        }
      } else {
        note = 'policy awaits approval; the wallet attaches once it is active'
      }

      const row = await upsertCeiling(db, {
        walletId,
        policyId: policy.id,
        policyName: name,
        approvalRequestId,
        state,
        spec,
        lastError: note,
      })
      return toView(row)
      } catch (error) {
        const message = error instanceof Error ? error.message : 'ceiling request failed'
        const row = await upsertCeiling(db, {
          walletId,
          policyId: null,
          policyName: name,
          approvalRequestId: null,
          state: 'failed',
          spec,
          lastError: message,
        })
        return toView(row)
      }
    },

    async get(walletId) {
      const row = await findCeiling(db, walletId)
      return row === null ? null : toView(row)
    },

    async reconcile(walletId) {
      const row = await findCeiling(db, walletId)
      if (row === null) return null
      if (row.policy_id === null) return toView(row)

      try {
        const policy = await fystack.getPolicy(row.policy_id)
        const wallets = policy.wallet_ids ?? []
        const attached = wallets.includes(walletId)

        let next: CeilingState
        let note: string | null = null

        if (policy.status === 'disabled') {
          next = 'failed'
          note = 'policy disabled at the vendor'
        } else if (policy.status !== 'active') {
          next = 'pending_approval'
          note = 'policy awaits approval'
        } else if (attached) {
          next = 'active'
        } else {
          // The policy is approved but this wallet is not on it: queue the attach.
          const queued = await fystack.attachPolicyToWallets(row.policy_id, [...wallets, walletId])
          next = queued.pendingApproval ? 'pending_approval' : 'active'
          note = queued.pendingApproval ? 'attachment queued for approval' : null
        }

        const updated = await upsertCeiling(db, {
          walletId,
          policyId: row.policy_id,
          policyName: row.policy_name,
          approvalRequestId: row.approval_request_id,
          state: next,
          spec: {
            perTransactionUsd: Number(row.per_transaction_usd),
            dailyUsd: Number(row.daily_usd),
            hourlyCount: row.hourly_count,
            assets: row.assets,
            autoApproveKeyId: row.auto_approve_key_id,
          },
          lastError: note,
        })
        return toView(updated)
      } catch (error) {
        // A read failure must not downgrade a ceiling we already know is active.
        const message = error instanceof IntegrationError ? error.message : 'reconcile failed'
        const updated = await upsertCeiling(db, {
          walletId,
          policyId: row.policy_id,
          policyName: row.policy_name,
          approvalRequestId: row.approval_request_id,
          state: row.state,
          spec: {
            perTransactionUsd: Number(row.per_transaction_usd),
            dailyUsd: Number(row.daily_usd),
            hourlyCount: row.hourly_count,
            assets: row.assets,
            autoApproveKeyId: row.auto_approve_key_id,
          },
          lastError: message,
        })
        return toView(updated)
      }
    },

    async reconcileOutstanding(limit = 20) {
      const rows = await listCeilingsByState(db, ['requested', 'pending_approval'], limit)
      let changed = 0
      for (const row of rows) {
        const before = row.state
        const after = await this.reconcile(row.wallet_id)
        if (after !== null && after.state !== before) changed += 1
      }
      return changed
    },
  }
}
