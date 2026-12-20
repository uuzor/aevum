import { createHash } from 'node:crypto'
import type { Database } from '../db/client.ts'
import type { Network } from '../network.ts'
import { trimTrailingZeros } from '../db/values.ts'
import { hashRequest } from '../db/errors.ts'
import {
  createWalletIdempotent,
  deleteWalletById,
  findWalletForOwner,
  failStalePendingWallets,
  listPendingWallets,
  listUnfundedWallets,
  listWalletsForOwner,
  updateWalletFromProvider,
} from '../db/repositories/wallets.ts'
import {
  createWithdrawalIdempotent,
  failWithdrawalSubmission,
  findWithdrawalForOwner,
  updateWithdrawalFromProvider,
  updateWithdrawalSubmission,
} from '../db/repositories/withdrawals.ts'
import { findCeiling, findCeilingsForWallets } from '../db/repositories/ceilings.ts'
import type { WalletCeilingRow, WalletRow, WithdrawalRow } from '../db/types.ts'
import { IntegrationError } from '../integrations/errors.ts'
import type { FystackClient } from '../integrations/fystack.ts'
import { WalletError } from './errors.ts'
import type { ReserveFunder } from './funder.ts'
import { DEFAULT_CEILING, type CeilingService, type CeilingSpec, type CeilingView } from './policy.ts'
import {
  INFLIGHT_WITHDRAWAL_STATUSES,
  WALLET_TYPES,
  isStellarAddress,
  normalizeWithdrawalStatus,
  parseAmount,
} from './values.ts'
import type { WalletType } from './values.ts'

export interface WalletView {
  id: string
  address: string | null
  chain: string
  label: string | null
  walletType: WalletType
  status: 'pending' | 'ready' | 'failed'
  /**
   * A ready wallet with no reserve cannot hold a cent, so this is part of the
   * wallet's own state rather than an ops detail.
   */
  reserve: {
    funded: boolean
    amountXlm: string | null
    txHash: string | null
    fundedAt: string | null
  }
  /** Null when no ceiling was requested. `enforced: false` means it is not in force yet. */
  ceiling: CeilingView | null
  createdAt: string
}

export interface WithdrawalView {
  id: string
  walletId: string
  status: string
  amount: string
  assetId: string
  assetSymbol: string | null
  recipientAddress: string
  autoApproved: boolean
  policyBypassed: boolean
  txHash: string | null
  errorReason: string | null
  createdAt: string
}

export interface ProvisionInput {
  label?: string
  walletType?: WalletType
  /** Overrides the default custody ceiling; accounts pass their own limits. */
  ceiling?: Partial<CeilingSpec>
}

export interface WithdrawInput {
  assetId: string
  amount: string
  recipientAddress: string
}

export interface ProvisionResult {
  wallet: WalletView
  replayed: boolean
}

export interface WithdrawResult {
  withdrawal: WithdrawalView
  replayed: boolean
}

export interface WalletServiceDeps {
  db: Database
  fystack: FystackClient
  /** Pays the Stellar base reserve. Without it a wallet has an address and no account. */
  funder?: ReserveFunder
  /** Governs outflows at the custody layer. Without it nothing caps a payout. */
  ceilings?: CeilingService
}

export interface WalletService {
  provision(
    owner: string,
    input: ProvisionInput,
    idempotencyKey: string,
    network: Network,
  ): Promise<ProvisionResult>
  list(owner: string, network: Network): Promise<WalletView[]>
  get(owner: string, walletId: string, network: Network): Promise<WalletView>
  withdraw(
    owner: string,
    walletId: string,
    input: WithdrawInput,
    idempotencyKey: string,
    network: Network,
  ): Promise<WithdrawResult>
  getWithdrawal(
    owner: string,
    walletId: string,
    withdrawalId: string,
    network: Network,
  ): Promise<WithdrawalView>
  /** Advances pending wallets; returns how many left the pending state. */
  refreshPendingWallets(limit?: number): Promise<number>
  /** Funds reserves and re-checks ceilings. Returns how many of each changed. */
  refreshOperations(limit?: number): Promise<{ funded: number; reconciled: number }>
}

export function createWalletService(deps: WalletServiceDeps): WalletService {
  const { db, fystack } = deps

  /**
   * Creation is asynchronous, so this records the provider id first and then
   * asks whether the wallet exists yet. A failure here means "not yet", never
   * "broken": the wallet row stays pending and the poller tries again.
   */
  async function settleWallet(id: string, fystackWalletId: string): Promise<WalletRow | null> {
    const recorded = await updateWalletFromProvider(db, {
      id,
      fystackWalletId,
      status: 'pending',
    })

    try {
      // Existence is the only trustworthy signal. `GET /wallets/creation-status/:id`
      // answers `2417 Key not found` for wallets that are working fine — including
      // the treasury wallet this project has been paying out of for weeks — so it
      // can never gate readiness. A wallet that returns a deposit address exists.
      const deposit = await fystack.getDepositAddress(fystackWalletId, { addressType: 'stellar' })
      if (deposit.address === undefined || deposit.address === '') return recorded
      const ready = await updateWalletFromProvider(db, { id, status: 'ready', address: deposit.address })
      if (ready === null) return null

      // Order matters: the account must exist before anything can be paid in,
      // and the ceiling governs what can be paid out.
      const funded = await ensureFunded(ready)
      await ensureCeiling(funded)
      return funded
    } catch {
      return recorded
    }
  }

  /**
   * A wallet that exists at the vendor but has no on-chain account cannot take a
   * deposit, so funding is part of becoming ready. Failure is not fatal: the row
   * stays unfunded and the poller picks it up, which makes the retry automatic.
   */
  async function ensureFunded(row: WalletRow): Promise<WalletRow> {
    if (deps.funder === undefined) return row
    if (row.status !== 'ready' || row.address === null || row.reserve_funded_at !== null) return row

    try {
      const result = await deps.funder.fundWallet(row)
      if (!result.alreadyFunded) {
        return { ...row, reserve_funded_at: new Date(), reserve_xlm: result.amountXlm, funding_tx_hash: result.txHash }
      }
      return row
    } catch {
      return row
    }
  }

  async function ensureCeiling(row: WalletRow, spec?: Partial<CeilingSpec>): Promise<void> {
    if (deps.ceilings === undefined) return
    if (row.status !== 'ready') return
    await deps.ceilings.request(row.id, ceilingSpec(spec))
  }

  async function toWalletViewWithCeiling(row: WalletRow): Promise<WalletView> {
    const ceiling = deps.ceilings === undefined ? null : await findCeiling(db, row.id)
    return toWalletView(row, ceiling)
  }

  async function refreshWithdrawal(row: WithdrawalRow, fystackWalletId: string): Promise<WithdrawalRow> {
    if (row.fystack_id === null) return row
    try {
      const remote = await fystack.getWithdrawal(fystackWalletId, row.fystack_id)
      const updated = await updateWithdrawalFromProvider(db, {
        fystackId: row.fystack_id,
        status: normalizeWithdrawalStatus(remote.status),
        txHash: remote.transaction?.tx_hash ?? null,
        errorReason: remote.error_reason ?? null,
      })
      return updated ?? row
    } catch {
      // A failed poll must not fail the read; the caller sees the last known state.
      return row
    }
  }

  return {
    async provision(owner, input, idempotencyKey, network) {
      const walletType = input.walletType ?? 'mpc'
      if (!WALLET_TYPES.includes(walletType)) {
        throw new WalletError('INVALID_WALLET_TYPE', `walletType must be one of ${WALLET_TYPES.join(', ')}`)
      }

      const requestHash = hashRequest({ label: input.label ?? null, walletType })

      // The reservation claims the key before any vendor call, so a concurrent
      // retry replays this row instead of provisioning a second wallet.
      const reservation = await createWalletIdempotent(db, {
        ownerAddress: owner,
        network,
        fystackWalletId: null,
        address: null,
        referenceId: idempotencyKey,
        requestHash,
        label: input.label ?? null,
        walletType,
        status: 'pending',
      })
      if (reservation.replayed) {
        return { wallet: await toWalletViewWithCeiling(reservation.record), replayed: true }
      }

      let created: { walletId: string }
      try {
        created = await fystack.createWallet({
          // Wallet names are unique per workspace, so the idempotency key is part
          // of the name: two children labelled "kid" must not collide, and a
          // retry after a failed create must not either.
          name: walletName(input.label, idempotencyKey, owner),
          walletType,
          walletPurpose: 'payment',
        })
      } catch (error) {
        // Nothing exists at the provider, so releasing the key is safe and lets
        // the caller retry with the same one.
        await deleteWalletById(db, reservation.record.id)
        throw toWalletError(error)
      }

      // From here Fystack knows the wallet: the row is never deleted again.
      const settled = await settleWallet(reservation.record.id, created.walletId)
      const row = settled ?? reservation.record
      if (settled !== null && input.ceiling !== undefined) {
        // settleWallet already asked for the default ceiling; a caller with its
        // own limits replaces it before the wallet is ever funded.
        await ensureCeiling(settled, input.ceiling)
      }
      return { wallet: await toWalletViewWithCeiling(row), replayed: false }
    },

    async list(owner, network) {
      const rows = await listWalletsForOwner(db, owner, network)
      if (deps.ceilings === undefined) return rows.map((row) => toWalletView(row))
      const ceilings = await findCeilingsForWallets(
        db,
        rows.map((row) => row.id),
      )
      const byWallet = new Map(ceilings.map((row) => [row.wallet_id, row]))
      return rows.map((row) => toWalletView(row, byWallet.get(row.id) ?? null))
    },

    async get(owner, walletId, network) {
      const row = await findWalletForOwner(db, walletId, owner, network)
      if (row === null) throw new WalletError('WALLET_NOT_FOUND', 'wallet not found')
      return toWalletViewWithCeiling(row)
    },

    async withdraw(owner, walletId, input, idempotencyKey, network) {
      const wallet = await findWalletForOwner(db, walletId, owner, network)
      if (wallet === null) throw new WalletError('WALLET_NOT_FOUND', 'wallet not found')
      if (wallet.status !== 'ready' || wallet.fystack_wallet_id === null) {
        throw new WalletError('WALLET_PENDING', 'wallet is still being created')
      }

      const amount = parseAmountOrThrow(input.amount)
      const assetId = input.assetId.trim()
      if (assetId === '') throw new WalletError('INVALID_AMOUNT', 'assetId is required')
      if (!isStellarAddress(input.recipientAddress)) {
        throw new WalletError('INVALID_RECIPIENT', 'recipientAddress must be a Stellar account or contract')
      }

      const requestHash = hashRequest({
        walletId: wallet.id,
        assetId,
        amount,
        recipientAddress: input.recipientAddress,
      })

      // Same reservation rule as provisioning, and it matters more here: two
      // rows for one key would be two payouts.
      const reservation = await createWithdrawalIdempotent(db, {
        ownerAddress: owner,
        network,
        walletId: wallet.id,
        fystackId: null,
        status: 'SUBMITTING',
        amount,
        assetId,
        recipientAddress: input.recipientAddress,
        referenceId: idempotencyKey,
        requestHash,
      })
      if (reservation.replayed) {
        return { withdrawal: toWithdrawalView(reservation.record), replayed: true }
      }

      try {
        const submission = await fystack.requestWithdrawal(
          wallet.fystack_wallet_id,
          { assetId, amount, recipientAddress: input.recipientAddress },
          { idempotencyKey: vendorIdempotencyKey(owner, idempotencyKey) },
        )

        // The creation response says PENDING_APPROVAL even when it bypassed
        // approval, so the booleans decide and the status is only a fallback.
        const status =
          submission.policyBypassed || submission.autoApproved
            ? 'PROCESSING'
            : normalizeWithdrawalStatus(submission.withdrawal.status)

        const updated = await updateWithdrawalSubmission(db, {
          id: reservation.record.id,
          fystackId: submission.withdrawal.id,
          status,
          autoApproved: submission.autoApproved,
          policyBypassed: submission.policyBypassed,
          txHash: submission.withdrawal.transaction?.tx_hash ?? null,
          errorReason: submission.withdrawal.error_reason ?? null,
        })

        return { withdrawal: toWithdrawalView(updated ?? reservation.record), replayed: false }
      } catch (error) {
        await failWithdrawalSubmission(db, {
          id: reservation.record.id,
          errorReason: error instanceof Error ? error.message : 'submission failed',
        })
        throw toWalletError(error)
      }
    },

    async getWithdrawal(owner, walletId, withdrawalId, network) {
      const wallet = await findWalletForOwner(db, walletId, owner, network)
      if (wallet === null) throw new WalletError('WALLET_NOT_FOUND', 'wallet not found')

      const row = await findWithdrawalForOwner(db, withdrawalId, owner, network)
      if (row === null || row.wallet_id !== wallet.id) {
        throw new WalletError('WITHDRAWAL_NOT_FOUND', 'withdrawal not found')
      }

      const current =
        INFLIGHT_WITHDRAWAL_STATUSES.includes(row.status) && wallet.fystack_wallet_id !== null
          ? await refreshWithdrawal(row, wallet.fystack_wallet_id)
          : row

      return toWithdrawalView(current)
    },

    async refreshPendingWallets(limit = 10) {
      // Before looking for progress, retire wallets the vendor accepted but never
      // created: a silent hang is the one outcome the caller cannot act on.
      await failStalePendingWallets(db, 10)

      const pending = await listPendingWallets(db, limit)
      let settled = 0

      for (const wallet of pending) {
        if (wallet.fystack_wallet_id === null) continue
        const after = await settleWallet(wallet.id, wallet.fystack_wallet_id)
        if (after !== null && after.status !== 'pending') settled += 1
      }

      return settled
    },

    async refreshOperations(limit = 10) {
      let funded = 0
      for (const wallet of await listUnfundedWallets(db, limit)) {
        const before = wallet.reserve_funded_at
        const after = await ensureFunded(wallet)
        if (before === null && after.reserve_funded_at !== null) funded += 1
      }

      const reconciled = deps.ceilings === undefined ? 0 : await deps.ceilings.reconcileOutstanding(limit)
      return { funded, reconciled }
    },
  }
}

function parseAmountOrThrow(raw: string): string {
  try {
    return parseAmount(raw)
  } catch (error) {
    throw new WalletError('INVALID_AMOUNT', error instanceof Error ? error.message : 'invalid amount')
  }
}

/** Unique per workspace, and stable for a given key, which is what a retry needs. */
function walletName(label: string | undefined, idempotencyKey: string, owner: string): string {
  const base = (label ?? `aether-${owner.slice(0, 8)}`).replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 40)
  const suffix = idempotencyKey.replace(/[^A-Za-z0-9]/g, '').slice(-10)
  return `${base}-${suffix}`.slice(0, 64)
}

function toWalletError(error: unknown): WalletError {
  if (error instanceof WalletError) return error
  if (error instanceof IntegrationError) {
    // Two vendor refusals are configuration, not bad input, and the message has
    // to carry the remedy or the caller cannot act on it.
    if (error.code === '2421') {
      return new WalletError(
        'COSIGNER_REQUIRED',
        'hd_mpc needs an HD master created in the Fystack dashboard and a server cosigner online at wallet creation',
      )
    }
    if (error.code === '2414') {
      return new WalletError(
        'WALLET_LIMIT_REACHED',
        `the workspace plan does not allow another wallet of this type: ${error.message}`,
      )
    }

    const rejected = error.httpStatus >= 400 && error.httpStatus < 500
    return new WalletError(
      rejected ? 'WITHDRAWAL_REJECTED' : 'UPSTREAM_UNAVAILABLE',
      error.message,
    )
  }
  return new WalletError(
    'UPSTREAM_UNAVAILABLE',
    error instanceof Error ? error.message : 'vendor request failed',
  )
}

/**
 * Fystack rejects any idempotency key that is not a UUID, so the caller's key
 * cannot be forwarded as-is. Deriving a name-based UUID keeps the property that
 * matters: the same caller and key always produce the same vendor key, so a
 * retry still collapses to one withdrawal.
 */
function vendorIdempotencyKey(owner: string, idempotencyKey: string): string {
  const bytes = createHash('sha256').update(`${owner}:${idempotencyKey}`).digest()
  bytes[6] = (bytes[6]! & 0x0f) | 0x50
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = bytes.subarray(0, 16).toString('hex')
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-')
}

function toWalletView(row: WalletRow, ceiling: WalletCeilingRow | null = null): WalletView {
  return {
    id: row.id,
    address: row.address,
    chain: row.chain,
    label: row.label,
    walletType: row.wallet_type,
    status: row.status,
    reserve: {
      funded: row.reserve_funded_at !== null,
      amountXlm: row.reserve_xlm,
      txHash: row.funding_tx_hash,
      fundedAt: row.reserve_funded_at?.toISOString() ?? null,
    },
    ceiling: ceiling === null ? null : ceilingView(ceiling),
    createdAt: row.created_at.toISOString(),
  }
}

function ceilingView(row: WalletCeilingRow): CeilingView {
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

function ceilingSpec(overrides: Partial<CeilingSpec> = {}): CeilingSpec {
  return {
    ...DEFAULT_CEILING,
    autoApproveKeyId: process.env.FYSTACK_API_KEY_ID?.trim() || null,
    ...overrides,
  }
}

function toWithdrawalView(row: WithdrawalRow): WithdrawalView {
  return {
    id: row.id,
    walletId: row.wallet_id,
    // SUBMITTING is our own pre-vendor state; callers see it as in flight.
    status: row.status === 'SUBMITTING' ? 'PROCESSING' : row.status,
    amount: trimTrailingZeros(row.amount),
    assetId: row.asset_id,
    assetSymbol: row.asset_symbol,
    recipientAddress: row.recipient_address,
    autoApproved: row.auto_approved,
    policyBypassed: row.policy_bypassed,
    txHash: row.tx_hash,
    errorReason: row.error_reason,
    createdAt: row.created_at.toISOString(),
  }
}
