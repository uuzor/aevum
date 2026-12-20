import type { Database } from '../db/client.ts'
import {
  addMember,
  attachWallet,
  createAccount,
  findAccountForMember,
  findAccountWallet,
  findLimits,
  findMember,
  listAccountWallets,
  listAccountsForOwner,
  listLedger,
  listMembers,
  payoutCountLastHour,
  payoutTotalLast24h,
  recordLedger,
  removeMember,
  upsertLimits,
} from '../db/repositories/accounts.ts'
import type {
  AccountLedgerRow,
  AccountLimitsRow,
  AccountMemberRow,
  AccountRow,
} from '../db/types.ts'
import type { Network } from '../network.ts'
import type { CeilingService, CeilingSpec } from '../wallets/policy.ts'
import type { WalletService, WalletView, WithdrawalView } from '../wallets/service.ts'
import { AccountError } from './errors.ts'
import {
  DEFAULT_ACCOUNT_LIMITS,
  assetSymbol,
  assertLimits,
  ceilingFor,
  decidePayout,
  resolveAssetId,
  round2,
  usdValue,
} from './limits.ts'
import type { AccountLimits } from './limits.ts'

export {
  CEILING_HEADROOM,
  DEFAULT_ACCOUNT_LIMITS,
  assetSymbol,
  assertLimits,
  ceilingFor,
  decidePayout,
  usdValue,
} from './limits.ts'
export type { AccountLimits, PayoutDecision, PayoutLimit, PayoutOutcome } from './limits.ts'

export type AccountRole = 'owner' | 'approver' | 'spender' | 'viewer'

export interface AccountView {
  id: string
  name: string
  kind: 'household' | 'team'
  role: AccountRole
  limits: AccountLimits
  members: Array<{ id: string; address: string; role: AccountRole }>
  wallets: Array<{
    walletId: string
    label: string | null
    address: string | null
    status: string
    reserveFunded: boolean
    ceilingState: string | null
    ceilingEnforced: boolean
  }>
  spentTodayUsd: string
  createdAt: string
}

export interface ChildWalletResult {
  wallet: WalletView
  replayed: boolean
}

export interface PayoutResult {
  withdrawal: WithdrawalView
  /** What our layer decided before the vendor was asked. */
  productCheck: { allowed: true; spentTodayUsd: string; remainingUsd: string }
  replayed: boolean
}

export interface AccountService {
  create(
    owner: string,
    input: { name: string; kind?: 'household' | 'team'; limits?: Partial<AccountLimits> },
  ): Promise<AccountView>
  list(owner: string): Promise<Array<{ id: string; name: string; kind: string; createdAt: string }>>
  get(actor: string, accountId: string): Promise<AccountView>
  addMember(
    actor: string,
    accountId: string,
    input: { address: string; role: AccountRole },
  ): Promise<AccountMemberRow>
  removeMember(actor: string, accountId: string, memberId: string): Promise<void>
  updateLimits(actor: string, accountId: string, limits: Partial<AccountLimits>): Promise<AccountView>
  createChildWallet(
    actor: string,
    accountId: string,
    input: { label?: string },
    idempotencyKey: string,
    network: Network,
  ): Promise<ChildWalletResult>
  payout(
    actor: string,
    accountId: string,
    walletId: string,
    input: { assetId: string; amount: string; recipientAddress: string; memo?: string },
    idempotencyKey: string,
    network: Network,
  ): Promise<PayoutResult>
  ledger(actor: string, accountId: string, limit?: number): Promise<AccountLedgerRow[]>
  /** Executes a payout whose approval has already been given. Not a public route. */
  executeApproved(
    actor: string,
    accountId: string,
    walletId: string,
    input: { assetId: string; amount: string; recipientAddress: string; memo?: string },
    idempotencyKey: string,
    network: Network,
  ): Promise<PayoutResult>
  preview(
    actor: string,
    accountId: string,
    input: { assetId: string; amount: string },
  ): Promise<{
    outcome: 'allowed' | 'approval_required' | 'refused'
    limit: string | null
    reason: string | null
    symbol: string
    usd: number | null
    spentTodayUsd: number
    remainingTodayUsd: number
    limits: AccountLimits
    ceiling: {
      perTransactionUsd: number
      dailyUsd: number
      hourlyCount: number
      assets: string[]
    }
  }>
  roleOf(actor: string, accountId: string): Promise<AccountRole | null>
}

export interface AccountServiceDeps {
  db: Database
  wallets: WalletService
  ceilings?: CeilingService
}

const ROLE_RANK: Record<AccountRole, number> = { viewer: 1, spender: 2, approver: 3, owner: 4 }

/** A ceiling breach can never be approved away, so it keeps its own error. */
function refusalCode(limit: string | null): 'ASSET_NOT_ALLOWED' | 'UNPRICED_ASSET' | 'LIMIT_EXCEEDED' {
  if (limit === 'asset') return 'ASSET_NOT_ALLOWED'
  if (limit === 'price') return 'UNPRICED_ASSET'
  return 'LIMIT_EXCEEDED'
}

export function createAccountService(deps: AccountServiceDeps): AccountService {
  const { db, wallets } = deps

  /** Everything a payout decision needs, read in one place so both gates agree. */
  async function spendState(accountId: string) {
    const row = await findLimits(db, accountId)
    const limits = row === null ? DEFAULT_ACCOUNT_LIMITS : toLimits(row)
    const [spent, count] = await Promise.all([
      payoutTotalLast24h(db, accountId),
      payoutCountLastHour(db, accountId),
    ])
    return { limits, ceiling: ceilingFor(limits), spentTodayUsd: Number(spent), countLastHour: count }
  }

  /** The money movement itself. Every gate above this ends in exactly one call. */
  async function execute(
    actor: string,
    accountId: string,
    walletId: string,
    input: { assetId: string; amount: string; recipientAddress: string; memo?: string },
    idempotencyKey: string,
    network: Network,
    symbol: string,
    usd: number,
  ): Promise<PayoutResult> {
    // A member of one account must never be able to name another's wallet.
    const child = await findAccountWallet(db, accountId, walletId, network)
    if (child === null) {
      throw new AccountError('WALLET_NOT_FOUND', 'wallet is not part of this account')
    }

    // The vendor looks a wallet up by the address that owns it, which is the
    // account owner for every child wallet. Authorisation is ours (role plus
    // limit), so the spender is authorised here and the owner signs; the ledger
    // still records the spender as the actor.
    const result = await wallets.withdraw(
      child.owner_address,
      walletId,
      {
        assetId: resolveAssetId(input.assetId),
        amount: input.amount,
        recipientAddress: input.recipientAddress,
      },
      idempotencyKey,
      network,
    )

    if (!result.replayed) {
      await recordLedger(db, {
        accountId,
        walletId,
        kind: 'payout',
        amount: input.amount,
        asset: symbol,
        amountUsd: usd,
        reference: result.withdrawal.id,
        actor,
        memo: input.memo ?? null,
      })
    }

    const after = await spendState(accountId)
    return {
      withdrawal: result.withdrawal,
      productCheck: {
        allowed: true,
        spentTodayUsd: round2(after.spentTodayUsd).toFixed(2),
        remainingUsd: Math.max(0, after.limits.dailyUsd - after.spentTodayUsd).toFixed(2),
      },
      replayed: result.replayed,
    }
  }

  async function requireRole(
    actor: string,
    accountId: string,
    minimum: AccountRole,
  ): Promise<AccountRow> {
    const account = await findAccountForMember(db, accountId, actor)
    if (account === null) throw new AccountError('ACCOUNT_NOT_FOUND', 'account not found')

    const member = await findMember(db, accountId, actor)
    if (member === null || ROLE_RANK[member.role] < ROLE_RANK[minimum]) {
      throw new AccountError('FORBIDDEN', `this action needs the ${minimum} role`)
    }
    return account
  }

  async function view(account: AccountRow, actor: string): Promise<AccountView> {
    const [members, walletRows, limits] = await Promise.all([
      listMembers(db, account.id),
      listAccountWallets(db, account.id),
      findLimits(db, account.id),
    ])

    const walletViews = await Promise.all(
      walletRows.map(async (row) => {
        const wallet = await wallets.get(account.owner_address, row.wallet_id, 'testnet').catch(() => null)
        return {
          walletId: row.wallet_id,
          label: row.label,
          address: wallet?.address ?? null,
          status: wallet?.status ?? 'unknown',
          reserveFunded: wallet?.reserve.funded ?? false,
          ceilingState: wallet?.ceiling?.state ?? null,
          ceilingEnforced: wallet?.ceiling?.enforced ?? false,
        }
      }),
    )

    const member = members.find((candidate) => candidate.member_address === actor)
    const spent = await payoutTotalLast24h(db, account.id)

    return {
      id: account.id,
      name: account.name,
      kind: account.kind,
      role: member?.role ?? 'viewer',
      limits: limits === null ? DEFAULT_ACCOUNT_LIMITS : toLimits(limits),
      members: members.map((row) => ({ id: row.id, address: row.member_address, role: row.role })),
      wallets: walletViews,
      spentTodayUsd: spent,
      createdAt: account.created_at.toISOString(),
    }
  }

  return {
    async create(owner, input) {
      const limits = { ...DEFAULT_ACCOUNT_LIMITS, ...input.limits }
      assertLimits(limits)

      const account = await createAccount(db, {
        ownerAddress: owner,
        name: input.name,
        kind: input.kind ?? 'household',
      })
      // The owner is a member too, so every permission check is one lookup.
      await addMember(db, { accountId: account.id, memberAddress: owner, role: 'owner' })
      await upsertLimits(db, { accountId: account.id, ...limits })

      return view(account, owner)
    },

    async list(owner) {
      const rows = await listAccountsForOwner(db, owner)
      return rows.map((row) => ({
        id: row.id,
        name: row.name,
        kind: row.kind,
        createdAt: row.created_at.toISOString(),
      }))
    },

    async get(actor, accountId) {
      const account = await requireRole(actor, accountId, 'viewer')
      return view(account, actor)
    },

    async addMember(actor, accountId, input) {
      await requireRole(actor, accountId, 'approver')
      if (input.role === 'owner') {
        throw new AccountError('FORBIDDEN', 'ownership cannot be granted, only transferred')
      }
      return addMember(db, { accountId, memberAddress: input.address, role: input.role })
    },

    async removeMember(actor, accountId, memberId) {
      await requireRole(actor, accountId, 'approver')
      const members = await listMembers(db, accountId)
      const target = members.find((member) => member.id === memberId)
      if (target === undefined) throw new AccountError('MEMBER_NOT_FOUND', 'member not found')
      if (target.role === 'owner') {
        throw new AccountError('FORBIDDEN', 'the owner cannot be removed from their own account')
      }
      await removeMember(db, accountId, memberId)
    },

    async updateLimits(actor, accountId, limits) {
      const account = await requireRole(actor, accountId, 'owner')
      const current = await findLimits(db, accountId)
      const merged: AccountLimits = {
        ...(current === null ? DEFAULT_ACCOUNT_LIMITS : toLimits(current)),
        ...limits,
      }
      assertLimits(merged)

      // The vendor ceiling is what actually holds, so a limit change has to reach
      // it too. That is a policy write, so it queues for approval. It goes first:
      // if the vendor refuses, our own row is untouched and the two still agree.
      // A ceiling left loose is the safe direction, a limit that reads saved
      // while nothing changed is not.
      if (deps.ceilings !== undefined) {
        for (const child of await listAccountWallets(db, accountId)) {
          await deps.ceilings.request(child.wallet_id, ceilingFor(merged))
        }
      }

      await upsertLimits(db, { accountId, ...merged })

      return view(account, actor)
    },

    async createChildWallet(actor, accountId, input, idempotencyKey, network) {
      const account = await requireRole(actor, accountId, 'approver')
      const limits = await findLimits(db, accountId)
      const effective = limits === null ? DEFAULT_ACCOUNT_LIMITS : toLimits(limits)

      const result = await wallets.provision(
        account.owner_address,
        {
          ...(input.label === undefined ? {} : { label: input.label }),
          // Consumer child wallets are `standard`: instant and cheap, and the
          // ceiling does the protecting. `hd_mpc` is a treasury choice.
          walletType: 'standard',
          ceiling: ceilingFor(effective),
        },
        idempotencyKey,
        network,
      )

      if (!result.replayed) {
        await attachWallet(db, {
          accountId,
          walletId: result.wallet.id,
          label: input.label ?? null,
        })
        if (result.wallet.reserve.amountXlm !== null) {
          await recordLedger(db, {
            accountId,
            walletId: result.wallet.id,
            kind: 'reserve',
            amount: result.wallet.reserve.amountXlm,
            asset: 'XLM',
            reference: result.wallet.reserve.txHash,
            actor,
            memo: 'Stellar base reserve and trustline',
          })
        }
      }

      return result
    },

    async payout(actor, accountId, walletId, input, idempotencyKey, network) {
      await requireRole(actor, accountId, 'spender')
      const state = await spendState(accountId)
      const symbol = assetSymbol(input.assetId)
      const usd = usdValue(input.assetId, input.amount)
      const decision = decidePayout({ ...state, symbol, usd })

      if (decision.outcome === 'refused') {
        throw new AccountError(refusalCode(decision.limit), decision.reason ?? 'refused')
      }
      if (decision.outcome === 'approval_required') {
        throw new AccountError(
          'LIMIT_EXCEEDED',
          `${decision.reason ?? 'above the limit'}. Ask for approval instead of paying directly.`,
        )
      }

      return await execute(actor, accountId, walletId, input, idempotencyKey, network, symbol, usd ?? 0)
    },

    /**
     * The execution half of a payout, without the soft-limit gate. Only an
     * approved request may call this: the owner has already said yes to the one
     * payout that crossed the limit, and the ceiling still applies underneath.
     */
    async executeApproved(actor, accountId, walletId, input, idempotencyKey, network) {
      const state = await spendState(accountId)
      const symbol = assetSymbol(input.assetId)
      const usd = usdValue(input.assetId, input.amount)
      const decision = decidePayout({ ...state, symbol, usd })

      if (decision.outcome === 'refused') {
        throw new AccountError(refusalCode(decision.limit), decision.reason ?? 'refused')
      }

      return await execute(actor, accountId, walletId, input, idempotencyKey, network, symbol, usd ?? 0)
    },

    /** What a payout would do, without doing it. The UI asks this to route. */
    async preview(actor, accountId, input) {
      await requireRole(actor, accountId, 'viewer')
      const state = await spendState(accountId)
      const symbol = assetSymbol(input.assetId)
      const usd = usdValue(input.assetId, input.amount)
      const decision = decidePayout({ ...state, symbol, usd })
      return {
        ...decision,
        symbol,
        usd: usd === null ? null : round2(usd),
        spentTodayUsd: round2(state.spentTodayUsd),
        remainingTodayUsd: round2(Math.max(0, state.limits.dailyUsd - state.spentTodayUsd)),
        limits: state.limits,
        // The ceiling as a person reads it. The key id it pins is the vendor's
        // business and stays out of a response the browser can see.
        ceiling: {
          perTransactionUsd: state.ceiling.perTransactionUsd,
          dailyUsd: state.ceiling.dailyUsd,
          hourlyCount: state.ceiling.hourlyCount,
          assets: state.ceiling.assets,
        },
      }
    },

    async roleOf(actor, accountId) {
      const member = await findMember(db, accountId, actor)
      return member?.role ?? null
    },

    async ledger(actor, accountId, limit = 50) {
      await requireRole(actor, accountId, 'viewer')
      return listLedger(db, accountId, limit)
    },
  }
}

function toLimits(row: AccountLimitsRow): AccountLimits {
  return {
    perTransactionUsd: Number(row.per_transaction_usd),
    dailyUsd: Number(row.daily_usd),
    hourlyCount: row.hourly_count,
    assets: row.assets,
  }
}
