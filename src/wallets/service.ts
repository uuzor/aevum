import { createHash } from 'node:crypto'
import type { Database } from '../db/client.ts'
import type { Network } from '../network.ts'
import { trimTrailingZeros } from '../db/values.ts'
import { hashRequest } from '../db/errors.ts'
import {
  createWalletIdempotent,
  deleteWalletById,
  findWalletForOwner,
  listPendingWallets,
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
import type { WalletRow, WithdrawalRow } from '../db/types.ts'
import { IntegrationError } from '../integrations/errors.ts'
import type { FystackClient } from '../integrations/fystack.ts'
import { WalletError } from './errors.ts'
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
}

export interface WalletService {
  provision(
    owner: string,
    input: ProvisionInput,
    idempotencyKey: string,
    network: Network,
  ): Promise<ProvisionResult>
  list(owner: string, network: Network): Promise<WalletView[]>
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
      const creation = await fystack.getWalletCreationStatus(fystackWalletId)
      if (creation.status === 'failed') {
        return await updateWalletFromProvider(db, { id, status: 'failed' })
      }
      if (creation.status !== 'success') return recorded

      const deposit = await fystack.getDepositAddress(fystackWalletId, { addressType: 'stellar' })
      return await updateWalletFromProvider(db, { id, status: 'ready', address: deposit.address })
    } catch {
      return recorded
    }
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
        return { wallet: toWalletView(reservation.record), replayed: true }
      }

      let created: { walletId: string }
      try {
        created = await fystack.createWallet({
          name: input.label ?? `aether-${owner.slice(0, 8)}`,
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
      return { wallet: toWalletView(settled ?? reservation.record), replayed: false }
    },

    async list(owner, network) {
      const rows = await listWalletsForOwner(db, owner, network)
      return rows.map(toWalletView)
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
      const pending = await listPendingWallets(db, limit)
      let settled = 0

      for (const wallet of pending) {
        if (wallet.fystack_wallet_id === null) continue
        const after = await settleWallet(wallet.id, wallet.fystack_wallet_id)
        if (after !== null && after.status !== 'pending') settled += 1
      }

      return settled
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

function toWalletError(error: unknown): WalletError {
  if (error instanceof WalletError) return error
  if (error instanceof IntegrationError) {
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

function toWalletView(row: WalletRow): WalletView {
  return {
    id: row.id,
    address: row.address,
    chain: row.chain,
    label: row.label,
    walletType: row.wallet_type,
    status: row.status,
    createdAt: row.created_at.toISOString(),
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
