import type { Database } from '../db/client.ts'
import {
  createPayoutRequest,
  expireStalePayoutRequests,
  findPayoutRequest,
  findPayoutRequestByKey,
  listApprovals,
  listPayoutRequests,
  recordApproval,
  setPayoutRequestState,
} from '../db/repositories/payout_requests.ts'
import type { PayoutRequestRow, PayoutRequestState } from '../db/types.ts'
import type { Network } from '../network.ts'
import { AccountError } from './errors.ts'
import type { AccountService, PayoutResult } from './service.ts'

/** How long an unanswered request stays meaningful. Prices and limits move. */
export const REQUEST_TTL_MS = 24 * 60 * 60 * 1000

/** A household has one decision-maker; a team treasury raises this number. */
export const DEFAULT_REQUIRED_APPROVALS = 1

const APPROVING_ROLES = new Set(['owner', 'approver'])

export interface PayoutRequestView {
  id: string
  accountId: string
  walletId: string
  requestedBy: string
  asset: string
  amount: string
  amountUsd: string
  recipientAddress: string
  memo: string | null
  state: PayoutRequestState
  /** Which limit made this a request rather than a payout. */
  reason: string | null
  requiredApprovals: number
  approvals: string[]
  withdrawalId: string | null
  expiresAt: string
  createdAt: string
}

export type RequestOutcome =
  /** Within every limit, so it was paid at once and no request exists. */
  | { outcome: 'executed'; payout: PayoutResult; request: null }
  /** Above a limit, so it waits for the owner. */
  | { outcome: 'pending'; request: PayoutRequestView; payout: null }

export interface PayoutRequestService {
  request(
    actor: string,
    accountId: string,
    walletId: string,
    input: { assetId: string; amount: string; recipientAddress: string; memo?: string },
    idempotencyKey: string,
    network: Network,
  ): Promise<RequestOutcome>
  approve(
    actor: string,
    accountId: string,
    requestId: string,
    network: Network,
  ): Promise<{ request: PayoutRequestView; payout: PayoutResult | null }>
  deny(actor: string, accountId: string, requestId: string, reason?: string): Promise<PayoutRequestView>
  list(
    actor: string,
    accountId: string,
    state?: PayoutRequestState,
  ): Promise<PayoutRequestView[]>
  get(actor: string, accountId: string, requestId: string): Promise<PayoutRequestView>
  /** Retires requests nobody answered. Returns how many. */
  expireStale(): Promise<number>
}

export interface PayoutRequestServiceDeps {
  db: Database
  accounts: AccountService
}

function toView(row: PayoutRequestRow, approvals: string[]): PayoutRequestView {
  return {
    id: row.id,
    accountId: row.account_id,
    walletId: row.wallet_id,
    requestedBy: row.requested_by,
    asset: row.asset_symbol,
    amount: row.amount,
    amountUsd: row.amount_usd,
    recipientAddress: row.recipient_address,
    memo: row.memo,
    state: row.state,
    reason: row.reason,
    requiredApprovals: row.required_approvals,
    approvals,
    withdrawalId: row.withdrawal_id,
    expiresAt: row.expires_at.toISOString(),
    createdAt: row.created_at.toISOString(),
  }
}

export function createPayoutRequestService(deps: PayoutRequestServiceDeps): PayoutRequestService {
  const { db, accounts } = deps

  async function view(row: PayoutRequestRow): Promise<PayoutRequestView> {
    return toView(row, await listApprovals(db, row.id))
  }

  /** Loads a request that belongs to this account, or says it does not exist. */
  async function owned(accountId: string, requestId: string): Promise<PayoutRequestRow> {
    const row = await findPayoutRequest(db, requestId)
    if (row === null || row.account_id !== accountId) {
      throw new AccountError('REQUEST_NOT_FOUND', 'payout request not found')
    }
    return row
  }

  async function requireApprover(actor: string, accountId: string): Promise<void> {
    const role = await accounts.roleOf(actor, accountId)
    if (role === null || !APPROVING_ROLES.has(role)) {
      throw new AccountError('FORBIDDEN', 'this action needs the owner or approver role')
    }
  }

  return {
    async request(actor, accountId, walletId, input, idempotencyKey, network) {
      // A double submit must not open two approvals.
      const existing = await findPayoutRequestByKey(db, accountId, idempotencyKey)
      if (existing !== null) {
        return { outcome: 'pending', request: await view(existing), payout: null }
      }

      const decision = await accounts.preview(actor, accountId, {
        assetId: input.assetId,
        amount: input.amount,
      })

      if (decision.outcome === 'refused') {
        throw new AccountError(
          decision.limit === 'asset'
            ? 'ASSET_NOT_ALLOWED'
            : decision.limit === 'price'
              ? 'UNPRICED_ASSET'
              : 'LIMIT_EXCEEDED',
          decision.reason ?? 'refused',
        )
      }

      // Small enough to be nobody's decision: pay it, exactly as before.
      if (decision.outcome === 'allowed') {
        const payout = await accounts.payout(
          actor,
          accountId,
          walletId,
          input,
          idempotencyKey,
          network,
        )
        return { outcome: 'executed', payout, request: null }
      }

      if (decision.usd === null) {
        throw new AccountError('UNPRICED_ASSET', 'this asset has no USD price')
      }

      const row = await createPayoutRequest(db, {
        accountId,
        walletId,
        requestedBy: actor,
        assetId: input.assetId,
        assetSymbol: decision.symbol,
        amount: input.amount,
        amountUsd: decision.usd,
        recipientAddress: input.recipientAddress,
        memo: input.memo ?? null,
        network,
        idempotencyKey,
        // Why this needed a person. Denial and failure overwrite it later.
        reason: decision.reason,
        requiredApprovals: DEFAULT_REQUIRED_APPROVALS,
        expiresAt: new Date(Date.now() + REQUEST_TTL_MS),
      })

      return { outcome: 'pending', request: await view(row), payout: null }
    },

    async approve(actor, accountId, requestId, network) {
      await requireApprover(actor, accountId)
      const row = await owned(accountId, requestId)

      if (row.state !== 'pending') {
        throw new AccountError('REQUEST_NOT_PENDING', `request is already ${row.state}`)
      }
      if (row.expires_at.getTime() <= Date.now()) {
        await setPayoutRequestState(db, {
          id: row.id,
          state: 'expired',
          reason: 'expired before anyone decided',
        })
        throw new AccountError('REQUEST_EXPIRED', 'this request expired; ask again')
      }
      // The whole point of the flow is a second person. An owner who wants to
      // spend past a limit raises the limit, which is itself audited.
      if (row.requested_by === actor) {
        throw new AccountError('SELF_APPROVAL', 'you cannot approve your own request')
      }

      const approvals = await recordApproval(db, row.id, actor)
      if (approvals < row.required_approvals) {
        return { request: await view(row), payout: null }
      }

      await setPayoutRequestState(db, {
        id: row.id,
        state: 'approved',
        decidedBy: actor,
        reason: row.reason,
      })

      try {
        // Executed as the account, so the money moves from the wallet that was
        // asked about. The ceiling still applies: an approval raises our limit,
        // never the vendor's.
        const payout = await accounts.executeApproved(
          row.requested_by,
          accountId,
          row.wallet_id,
          {
            assetId: row.asset_id,
            amount: row.amount,
            recipientAddress: row.recipient_address,
            ...(row.memo === null ? {} : { memo: row.memo }),
          },
          `${row.idempotency_key}:approved`,
          network,
        )
        const done = await setPayoutRequestState(db, {
          id: row.id,
          state: 'executed',
          decidedBy: actor,
          reason: row.reason,
          withdrawalId: payout.withdrawal.id,
        })
        return { request: await view(done ?? row), payout }
      } catch (error) {
        // The approval stands but the payout did not: keep the reason so the
        // owner can see why, rather than losing it in a log.
        const failed = await setPayoutRequestState(db, {
          id: row.id,
          state: 'failed',
          decidedBy: actor,
          reason: error instanceof Error ? error.message : 'payout failed',
        })
        if (failed !== null) await view(failed)
        throw error
      }
    },

    async deny(actor, accountId, requestId, reason) {
      await requireApprover(actor, accountId)
      const row = await owned(accountId, requestId)
      if (row.state !== 'pending') {
        throw new AccountError('REQUEST_NOT_PENDING', `request is already ${row.state}`)
      }
      const denied = await setPayoutRequestState(db, {
        id: row.id,
        state: 'denied',
        decidedBy: actor,
        reason: reason ?? 'denied by an approver',
      })
      return await view(denied ?? row)
    },

    async list(actor, accountId, state) {
      // Viewers can see the queue: a child should know what is waiting on them
      // or on their parent.
      await accounts.get(actor, accountId)
      const rows = await listPayoutRequests(db, accountId, state === undefined ? {} : { state })
      return Promise.all(rows.map((row) => view(row)))
    },

    async get(actor, accountId, requestId) {
      await accounts.get(actor, accountId)
      return await view(await owned(accountId, requestId))
    },

    async expireStale() {
      const expired = await expireStalePayoutRequests(db)
      return expired.length
    },
  }
}
