import type { Database } from '../db/client.ts'
import {
  addMember,
  attachWallet,
  createAccount,
  findAccountForMember,
  findLimits,
  findMember,
  listAccountWallets,
  listAccountsForOwner,
  listLedger,
  listMembers,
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

export type AccountRole = 'owner' | 'approver' | 'spender' | 'viewer'

export interface AccountLimits {
  perTransactionUsd: number
  dailyUsd: number
  hourlyCount: number
  assets: string[]
}

export const DEFAULT_ACCOUNT_LIMITS: AccountLimits = {
  perTransactionUsd: 200,
  dailyUsd: 500,
  hourlyCount: 10,
  assets: ['USDC', 'XLM'],
}

/**
 * The ceiling is set above the product limit on purpose. Our layer refuses first,
 * so a bug here is bounded by the difference rather than by the whole balance,
 * and changing our own limits never needs a vendor approval to stay safe.
 */
export const CEILING_HEADROOM = 1.25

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
}

export interface AccountServiceDeps {
  db: Database
  wallets: WalletService
  ceilings?: CeilingService
}

const ROLE_RANK: Record<AccountRole, number> = { viewer: 1, spender: 2, approver: 3, owner: 4 }

export function createAccountService(deps: AccountServiceDeps): AccountService {
  const { db, wallets } = deps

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

      await upsertLimits(db, { accountId, ...merged })

      // The vendor ceiling is what actually holds, so a limit change has to reach
      // it too. That is a policy write, so it queues for approval.
      if (deps.ceilings !== undefined) {
        for (const child of await listAccountWallets(db, accountId)) {
          await deps.ceilings.request(child.wallet_id, ceilingFor(merged))
        }
      }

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
      const limits = await findLimits(db, accountId)
      const effective = limits === null ? DEFAULT_ACCOUNT_LIMITS : toLimits(limits)

      const symbol = assetSymbol(input.assetId)
      const usd = usdValue(input.assetId, input.amount)
      if (usd === null) {
        throw new AccountError('UNPRICED_ASSET', 'this asset has no USD price, so it cannot be limited')
      }
      if (!effective.assets.includes(symbol)) {
        throw new AccountError('ASSET_NOT_ALLOWED', `${symbol} may not leave this account`)
      }
      if (usd > effective.perTransactionUsd) {
        throw new AccountError(
          'LIMIT_EXCEEDED',
          `payout is ${usd.toFixed(2)} USD, above the ${effective.perTransactionUsd} USD per-payout limit`,
        )
      }

      const spent = Number(await payoutTotalLast24h(db, accountId))
      if (spent + usd > effective.dailyUsd) {
        throw new AccountError(
          'LIMIT_EXCEEDED',
          `payout would take today to ${(spent + usd).toFixed(2)} USD, above the ${effective.dailyUsd} USD daily limit`,
        )
      }

      // A member of one account must never be able to name another's wallet.
      const children = await listAccountWallets(db, accountId)
      if (!children.some((child) => child.wallet_id === walletId)) {
        throw new AccountError('WALLET_NOT_FOUND', 'wallet is not part of this account')
      }

      const result = await wallets.withdraw(
        actor,
        walletId,
        {
          assetId: input.assetId,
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
          reference: result.withdrawal.id,
          actor,
          memo: input.memo ?? null,
        })
        await db.query(
          'UPDATE account_ledger SET amount_usd = $2 WHERE reference = $1 AND kind = $3',
          [result.withdrawal.id, usd, 'payout'],
        )
      }

      return {
        withdrawal: result.withdrawal,
        productCheck: {
          allowed: true,
          spentTodayUsd: (spent + usd).toFixed(2),
          remainingUsd: Math.max(0, effective.dailyUsd - spent - usd).toFixed(2),
        },
        replayed: result.replayed,
      }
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

export function ceilingFor(limits: AccountLimits): CeilingSpec {
  return {
    perTransactionUsd: round2(limits.perTransactionUsd * CEILING_HEADROOM),
    dailyUsd: round2(limits.dailyUsd * CEILING_HEADROOM),
    hourlyCount: limits.hourlyCount,
    assets: limits.assets,
    autoApproveKeyId: process.env.FYSTACK_API_KEY_ID?.trim() || null,
  }
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

function assertLimits(limits: AccountLimits): void {
  if (limits.perTransactionUsd <= 0 || limits.dailyUsd <= 0 || limits.hourlyCount <= 0) {
    throw new AccountError('INVALID_LIMITS', 'limits must be positive')
  }
  if (limits.perTransactionUsd > limits.dailyUsd) {
    throw new AccountError('INVALID_LIMITS', 'the per-payout limit cannot exceed the daily limit')
  }
  if (limits.assets.length === 0) {
    throw new AccountError('INVALID_LIMITS', 'at least one asset must be allowed')
  }
}

/** USDC is the unit the limits are written in; XLM is priced at the configured rate. */
export function usdValue(assetId: string, amount: string): number | null {
  const symbol = assetSymbol(assetId)
  const quantity = Number(amount)
  if (!Number.isFinite(quantity) || quantity <= 0) return null

  if (symbol === 'USDC') return quantity
  if (symbol === 'XLM') {
    const rate = Number(process.env.XLM_USD_RATE ?? '0.1183')
    return Number.isFinite(rate) && rate > 0 ? quantity * rate : null
  }
  return null
}

/**
 * A vendor asset id is a UUID, so the symbol is not recoverable from it. The two
 * the product uses are configured, so they are matched by id first, then by
 * symbol when a caller passes one.
 */
export function assetSymbol(assetId: string): string {
  const usdc = process.env.FYSTACK_STELLAR_USDC_ASSET_ID?.trim()
  const xlm = process.env.FYSTACK_STELLAR_XLM_ASSET_ID?.trim()
  if (usdc !== undefined && usdc !== '' && assetId === usdc) return 'USDC'
  if (xlm !== undefined && xlm !== '' && assetId === xlm) return 'XLM'
  return assetId.toUpperCase()
}
