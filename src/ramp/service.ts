import type { Bank } from '@gaian-network/sdk'
import type { AuthService } from '../auth/service.ts'
import type { Database } from '../db/client.ts'
import type { Network } from '../network.ts'
import { hashRequest } from '../db/errors.ts'
import { replayOrConflict } from '../db/repositories/idempotency.ts'
import {
  createRampOrderIdempotent,
  createRampQuote,
  findRampOrderByReference,
  findRampOrderForOwner,
  findRampQuote,
  findRampUserById,
  findRampUserForOwner,
  listRampOrdersForOwner,
  updateRampOrderStatus,
  updateRampUserKyc,
  upsertRampUser,
} from '../db/repositories/ramp.ts'
import {
  deletePayoutAccount as deletePayoutAccountRow,
  findPayoutAccount,
  listPayoutAccounts as listPayoutAccountRows,
  savePayoutAccount as savePayoutAccountRow,
  setDefaultPayoutAccount as setDefaultPayoutAccountRow,
} from '../db/repositories/payout_accounts.ts'
import { listWalletsForOwner } from '../db/repositories/wallets.ts'
import type { RampOrderPageRow } from '../db/repositories/ramp.ts'
import type { PayoutAccountRow, RampOrderRow, RampPayout, RampUserRow } from '../db/types.ts'
import { trimTrailingZeros } from '../db/values.ts'
import { AppError, ValidationError } from '../http/errors.ts'
import { IntegrationError } from '../integrations/errors.ts'
import type { GaianClientApi } from '../integrations/gaian.ts'
import {
  DEFAULT_SETTLEMENT_CURRENCY,
  KYC_REFRESH_MS,
  ORDER_REFRESH_MS,
  STELLAR_CHAIN_ID,
  isKycTerminal,
  isTerminalOrderStatus,
  isUuid,
  normalizeKycStatus,
} from './values.ts'

export interface RampUserView {
  id: string
  gaianUserId: string
  kycStatus: string
  kycApproved: boolean
  updatedAt: string
}

export interface RampOrderView {
  id: string
  quoteId: string
  /** Which way the money moves; `off` pays out to a bank account. */
  direction: 'on' | 'off'
  /** Null for an on-ramp order. */
  payout: RampPayout | null
  /** The vendor's numeric order state, paired with the label it gives it. */
  status: number
  statusLabel: string | null
  terminal: boolean
  fiatAmount: string
  fiatCurrency: string
  settlementAmount: string
  settlementCurrency: string
  depositAddress: string
  memo: string | null
  /** Unsigned envelope for the payer to sign. Null only for rows predating storage. */
  encodedTransaction: string | null
  expiresAt: string | null
  txHash: string | null
  createdAt: string
  updatedAt: string
}

export interface QuoteInput {
  qrString: string
  amount: number
  chainId?: number
  settlementCurrency?: string
}

export interface SellQuoteInput {
  /**
   * A saved account wins over the raw fields, and the raw fields are then
   * optional: the payout form's one-tap path names the row, and the server
   * reads the number instead of trusting one from the browser.
   */
  payoutAccountId?: string
  country?: string
  accountNumber?: string
  bankCode?: string
  /** Fiat amount to deliver, in the country's own currency. */
  amount: number
  chainId?: number
  settlementCurrency?: string
}

/** A saved account as the API reports it: the number masked, never full. */
export interface SavedPayoutAccountView {
  id: string
  country: string
  bankCode: string
  accountNumberMasked: string
  beneficiaryName: string | null
  isDefault: boolean
  createdAt: string
}

export interface SavePayoutAccountInput {
  country: string
  accountNumber: string
  bankCode: string
  beneficiaryName?: string
  isDefault?: boolean
}

export interface SellQuoteView {
  quoteId: string
  direction: 'off'
  fiatAmount: string
  fiatCurrency: string
  settlementAmount: string
  settlementCurrency: string
  exchangeRate: string
  protocolFeeUsd: string
  minimumFeeUsd: string
  expiresAt: string
  payout: RampPayout
}

export interface ListOrdersInput {
  limit?: number
  /** Opaque, from the previous page's `nextCursor`. */
  cursor?: string
  direction?: 'on' | 'off'
}

export interface OrderPage {
  orders: RampOrderView[]
  /** Null when this is the last page. */
  nextCursor: string | null
}

export interface PayoutAccountView {
  country: string
  accountNumber: string
  bankCode: string
  valid: boolean
  accountName: string | null
}

export interface RampWalletLinkView {
  address: string
  isPrimary: boolean
  /**
   * Where an order actually pays from. Linking a wallet does not change it:
   * Gaian keeps the first linked wallet primary for good, so this is reported
   * next to the new wallet rather than left for the client to assume.
   */
  settlementAddress: string | null
}

const DEFAULT_PAGE_SIZE = 20
const MAX_PAGE_SIZE = 100
const CURSOR_AT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface RampServiceDeps {
  db: Database
  gaian: GaianClientApi
  auth: AuthService
  kycCallbackUrl: string
}

export interface RampService {
  ensureUser(
    ownerAddress: string,
    network: Network,
  ): Promise<{ user: RampUserView; created: boolean }>
  status(ownerAddress: string, id: string, network: Network): Promise<RampUserView>
  kycLink(
    ownerAddress: string,
    id: string,
    network: Network,
  ): Promise<{ kycUrl: string; kycStatus: string }>
  markets(ownerAddress: string, id: string, network: Network): Promise<Record<string, unknown>>
  linkWallet(
    ownerAddress: string,
    id: string,
    proof: { address: string; nonce: string; signature: string },
    network: Network,
  ): Promise<RampWalletLinkView>
  quote(
    ownerAddress: string,
    input: QuoteInput,
    network: Network,
  ): Promise<Awaited<ReturnType<GaianClientApi['quote']>>>
  banks(country: string): Promise<{ country: string; banks: Bank[] }>
  verifyPayoutAccount(input: {
    country: string
    accountNumber: string
    bankCode: string
  }): Promise<PayoutAccountView>
  listPayoutAccounts(ownerAddress: string): Promise<SavedPayoutAccountView[]>
  savePayoutAccount(
    ownerAddress: string,
    input: SavePayoutAccountInput,
  ): Promise<{ account: SavedPayoutAccountView; created: boolean }>
  removePayoutAccount(ownerAddress: string, id: string): Promise<void>
  makePayoutAccountDefault(ownerAddress: string, id: string): Promise<SavedPayoutAccountView>
  sellQuote(ownerAddress: string, input: SellQuoteInput, network: Network): Promise<SellQuoteView>
  placeOrder(
    ownerAddress: string,
    input: { quoteId: string },
    idempotencyKey: string,
    network: Network,
  ): Promise<{ order: RampOrderView; replayed: boolean }>
  verify(
    ownerAddress: string,
    id: string,
    transactionHash: string,
    network: Network,
  ): Promise<{ verified: boolean; statusLabel: string; message: string; order: RampOrderView }>
  order(ownerAddress: string, id: string, network: Network): Promise<RampOrderView>
  list(ownerAddress: string, input: ListOrdersInput, network: Network): Promise<OrderPage>
}

/**
 * Gaian answers 403 for two unrelated refusals: KYC is not approved, and the
 * payer's nationality is not accepted in the destination market. They look
 * alike but the fix differs — resubmitting KYC never clears the second — so the
 * vendor's wording is the only thing that separates them. That makes this a
 * dependency on a vendor string, which is worth knowing before it breaks.
 */
const NATIONALITY_REFUSAL = /nationality|not permitted/i

export function createRampService(deps: RampServiceDeps): RampService {
  const { db, gaian } = deps

  function toView(row: RampUserRow): RampUserView {
    return {
      id: row.id,
      gaianUserId: row.gaian_user_id,
      kycStatus: row.kyc_status,
      kycApproved: row.kyc_status === 'APPROVED',
      updatedAt: row.updated_at.toISOString(),
    }
  }

  function toOrderView(row: RampOrderRow): RampOrderView {
    const status = Number(row.status)
    return {
      id: row.id,
      quoteId: row.quote_id,
      direction: row.direction,
      payout: toPayoutView(row),
      status: Number.isFinite(status) ? status : -1,
      statusLabel: row.status_label,
      terminal: isTerminalOrderStatus(status),
      fiatAmount: trimTrailingZeros(row.fiat_amount),
      fiatCurrency: row.fiat_currency,
      settlementAmount: trimTrailingZeros(row.settlement_amount),
      settlementCurrency: row.settlement_currency,
      depositAddress: row.deposit_address,
      memo: row.memo,
      encodedTransaction: row.encoded_transaction,
      expiresAt: row.expires_at?.toISOString() ?? null,
      txHash: row.tx_hash,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    }
  }

  function encodeCursor(row: RampOrderPageRow): string {
    return Buffer.from(`${row.cursor_at}|${row.id}`).toString('base64url')
  }

  /**
   * A cursor is opaque on purpose: clients should pass it back, not take it
   * apart, so a malformed one is a client bug and is refused rather than
   * silently treated as "start from the beginning".
   */
  function decodeCursor(cursor: string): { cursorAt: string; id: string } {
    const raw = Buffer.from(cursor, 'base64url').toString('utf8')
    const separator = raw.lastIndexOf('|')
    const cursorAt = raw.slice(0, Math.max(separator, 0))
    const id = separator === -1 ? '' : raw.slice(separator + 1)
    // The timestamp is passed back as text: parsing it into a Date here would
    // reintroduce the millisecond truncation this cursor exists to avoid.
    if (!CURSOR_AT_PATTERN.test(cursorAt) || !UUID_PATTERN.test(id)) {
      throw new ValidationError('cursor', 'cursor is not one this API issued')
    }
    return { cursorAt, id }
  }

  function toPayoutView(row: RampOrderRow): RampPayout | null {
    if (row.payout_account_number === null) return null
    return {
      country: row.payout_country!,
      bankCode: row.payout_bank_code!,
      accountNumber: maskPayoutNumber(row.payout_account_number),
      beneficiaryName: row.payout_beneficiary_name,
    }
  }

  /**
   * Enough of a number to recognise the account, and not enough to be one. The
   * last four are what a user checks against their bank app; the rest never
   * leaves the database on a read route.
   */
  function maskPayoutNumber(accountNumber: string): string {
    const visible = accountNumber.slice(-4)
    return `•••• ${visible}`
  }

  const maskAccountNumber = maskPayoutNumber

  function toPayoutAccountView(row: PayoutAccountRow): SavedPayoutAccountView {
    return {
      id: row.id,
      country: row.country,
      bankCode: row.bank_code,
      accountNumberMasked: maskAccountNumber(row.account_number),
      beneficiaryName: row.beneficiary_name,
      isDefault: row.is_default,
      createdAt: row.created_at.toISOString(),
    }
  }

  function notFound(): AppError {
    return new AppError(404, 'RAMP_USER_NOT_FOUND', 'no ramp user with that id for this caller')
  }

  /**
   * A 4xx from the vendor is a refusal of what the caller asked for, and its
   * message is written for the payer — `Amount must be at least 10,000 VND` is
   * the only explanation the client can give. A 5xx describes our own request
   * and stays internal.
   */
  async function callVendor<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn()
    } catch (error) {
      if (!(error instanceof IntegrationError)) throw error
      const message = error.message
      if (error.httpStatus === 403) {
        if (NATIONALITY_REFUSAL.test(message)) {
          throw new AppError(403, 'PAYMENT_NOT_PERMITTED', message)
        }
        throw new AppError(403, 'KYC_REQUIRED', 'KYC must be approved before this operation')
      }
      if (error.httpStatus === 400) throw new AppError(400, 'VENDOR_REFUSED', message)
      if (error.httpStatus === 409) throw new AppError(409, 'VENDOR_CONFLICT', message)
      // 5xx means the vendor failed, not that this process did; saying so keeps
      // the caller from treating a vendor outage as a bug on their side.
      if (error.httpStatus >= 500) {
        throw new AppError(502, 'VENDOR_UNAVAILABLE', `${error.integration} is unavailable`)
      }
      throw error
    }
  }

  async function requireUser(
    ownerAddress: string,
    id: string,
    network: Network,
  ): Promise<RampUserRow> {
    if (!isUuid(id)) throw notFound()
    const row = await findRampUserById(db, id, ownerAddress, network)
    if (row === null) throw notFound()
    return row
  }

  async function requireRampUser(ownerAddress: string, network: Network): Promise<RampUserRow> {
    const row = await findRampUserForOwner(db, ownerAddress, network)
    if (row === null) {
      throw new AppError(404, 'RAMP_USER_NOT_FOUND', 'create a ramp user before quoting')
    }
    return row
  }

  async function requireOrder(
    ownerAddress: string,
    id: string,
    network: Network,
  ): Promise<RampOrderRow> {
    const missing = (): AppError =>
      new AppError(404, 'RAMP_ORDER_NOT_FOUND', 'no ramp order with that id for this caller')
    if (!isUuid(id)) throw missing()
    const row = await findRampOrderForOwner(db, id, ownerAddress, network)
    if (row === null) throw missing()
    return row
  }

  /**
   * Where a payout goes: either a saved account the caller owns, or the three
   * fields they typed. Naming a row is the preferred path — it keeps the number
   * out of the browser and out of request logs — and a row that belongs to
   * someone else is a 404, not a 403, so ids cannot be probed.
   */
  async function resolveDestination(
    ownerAddress: string,
    input: SellQuoteInput,
  ): Promise<{ country: string; bankCode: string; accountNumber: string }> {
    if (input.payoutAccountId !== undefined) {
      if (!isUuid(input.payoutAccountId)) {
        throw new AppError(404, 'PAYOUT_ACCOUNT_NOT_FOUND', 'no saved account with that id')
      }
      const saved = await findPayoutAccount(db, input.payoutAccountId, ownerAddress)
      if (saved === null) {
        throw new AppError(404, 'PAYOUT_ACCOUNT_NOT_FOUND', 'no saved account with that id')
      }
      return { country: saved.country, bankCode: saved.bank_code, accountNumber: saved.account_number }
    }

    if (
      input.country === undefined ||
      input.bankCode === undefined ||
      input.accountNumber === undefined
    ) {
      throw new ValidationError(
        'payoutAccountId',
        'send a saved account id, or country, bankCode and accountNumber',
      )
    }
    return { country: input.country, bankCode: input.bankCode, accountNumber: input.accountNumber }
  }

  return {
    /**
     * One Gaian user per address, enforced by `ramp_users.owner_address UNIQUE`.
     * Both paths converge on the same row: Gaian refuses to link one address to
     * two users, so a racing caller adopts the user the address already has.
     */
    async ensureUser(ownerAddress, network) {
      const existing = await findRampUserForOwner(db, ownerAddress, network)
      if (existing !== null) return { user: toView(existing), created: false }

      const { userId, kycStatus } = await gaian.ensureUserForWallet(ownerAddress)
      const row = await upsertRampUser(db, {
        ownerAddress,
        network,
        gaianUserId: userId,
        // A brand-new vendor user has no status yet; one recovered from a wallet
        // we already know carries whatever that identity has passed.
        ...(kycStatus === undefined ? {} : { kycStatus: normalizeKycStatus(kycStatus) }),
      })
      // `created` answers "did this call create the caller's ramp user", which is
      // what the status code is read as. A second address on a known identity
      // gets its own new row even though the vendor user already existed.
      return { user: toView(row), created: true }
    },

    async status(ownerAddress, id, network) {
      const row = await requireUser(ownerAddress, id, network)
      if (isKycTerminal(row.kyc_status)) return toView(row)

      // The vendor's own read lags its write, so a reading taken seconds ago is
      // as good as a fresh one and costs nothing.
      if (Date.now() - row.updated_at.getTime() < KYC_REFRESH_MS) return toView(row)

      const user = await callVendor(() => gaian.getUser(row.gaian_user_id))
      const updated = await updateRampUserKyc(db, {
        ownerAddress,
        network,
        kycStatus: normalizeKycStatus(user.kycStatus),
      })
      return toView(updated ?? row)
    },

    async kycLink(ownerAddress, id, network) {
      const row = await requireUser(ownerAddress, id, network)
      // Didit sessions are time-limited, so they are minted per request and
      // never stored or returned by the status endpoint.
      const { url } = await callVendor(() =>
        gaian.generateKycLink({ userId: row.gaian_user_id, callbackUrl: deps.kycCallbackUrl }),
      )
      return { kycUrl: url, kycStatus: row.kyc_status }
    },

    async markets(ownerAddress, id, network) {
      const row = await requireUser(ownerAddress, id, network)
      return callVendor(() => gaian.getMarkets(row.gaian_user_id))
    },

    /**
     * Adds a second Stellar address to the caller's Gaian identity, after making
     * the caller prove they hold its key. Two refusals come before that proof:
     *
     * - An address we provisioned through Fystack cannot sign a transaction, so
     *   attaching one would only produce orders nobody can pay.
     * - An address already linked to a different Gaian user cannot be moved, and
     *   Gaian answers `409 wallet address already registed` in a way that is easy
     *   to mistake for a duplicate of our own, so it is checked first and named.
     *
     * What this does not do is move settlement. Gaian keeps the first wallet
     * primary, so the response carries `settlementAddress` to say where orders
     * will still pay from — a client that assumed otherwise would tell a user
     * their money goes somewhere it does not.
     */
    async linkWallet(ownerAddress, id, proof, network) {
      const row = await requireUser(ownerAddress, id, network)

      const custodied = await listWalletsForOwner(db, ownerAddress, network)
      if (custodied.some((wallet) => wallet.address === proof.address)) {
        throw new AppError(
          400,
          'ADDRESS_NOT_SELF_CUSTODIED',
          'that address is held by Fystack and cannot sign the deposit transaction',
        )
      }

      await deps.auth.proveControl(proof, 'link-wallet', network)

      const linkedTo = await callVendor(() => gaian.findUserByWallet(proof.address))
      if (linkedTo !== null && linkedTo !== row.gaian_user_id) {
        throw new AppError(
          409,
          'ADDRESS_ALREADY_LINKED',
          'that address is already linked to a different ramp identity',
        )
      }
      if (linkedTo === null) {
        await callVendor(() => gaian.linkWallet({ userId: row.gaian_user_id, address: proof.address }))
      }

      const wallets = await callVendor(() => gaian.listWallets(row.gaian_user_id))
      const primary = wallets.find((wallet) => wallet.isPrimary)
      return {
        address: proof.address,
        isPrimary: wallets.some((wallet) => wallet.address === proof.address && wallet.isPrimary),
        settlementAddress: primary?.address ?? null,
      }
    },

    /**
     * The user id comes from our row, never from the body: a caller who could
     * name another user would be quoting against someone else's KYC and limits.
     * The quote is stored because it is the only record of the fiat side, and
     * because the order route must be able to prove the quote is the caller's.
     */
    async quote(ownerAddress, input, network) {
      const user = await requireRampUser(ownerAddress, network)
      const quote = await callVendor(() =>
        gaian.quote({
          userId: user.gaian_user_id,
          qrString: input.qrString,
          amount: input.amount,
          chainId: input.chainId ?? STELLAR_CHAIN_ID,
          settlementCurrency: input.settlementCurrency ?? DEFAULT_SETTLEMENT_CURRENCY,
        }),
      )

      await createRampQuote(db, {
        ownerAddress,
        network,
        quoteId: quote.quoteId,
        direction: 'on',
        fiatAmount: quote.fiatAmount.toFixed(2),
        fiatCurrency: quote.fiatCurrency,
        settlementAmount: quote.settlementAmount,
        settlementCurrency: quote.settlementCurrency,
        exchangeRate: quote.exchangeRate,
        expiresAt: new Date(quote.expiresAt),
      })
      return quote
    },

    /**
     * The banks a payout can go to. Gaian documents this as production-only and
     * its sandbox answers `502`, so this surfaces as `VENDOR_UNAVAILABLE` rather
     * than as an empty list — an empty list would read as "no banks in this
     * country", which is a different and wrong answer.
     */
    async banks(country) {
      const banks = await callVendor(() => gaian.listBanks(country))
      return { country, banks }
    },

    /**
     * Confirms a beneficiary account before a quote names it. `valid: false` is
     * the vendor's answer, not an error: a wrong account number is a normal
     * thing for a user to type.
     */
    async verifyPayoutAccount(input) {
      const result = await callVendor(() =>
        gaian.verifyAccount({
          country: input.country,
          accountNumber: input.accountNumber,
          code: input.bankCode,
        }),
      )
      return {
        country: input.country,
        accountNumber: input.accountNumber,
        bankCode: input.bankCode,
        valid: result.valid,
        accountName: result.accountName,
      }
    },

    async listPayoutAccounts(ownerAddress) {
      const rows = await listPayoutAccountRows(db, ownerAddress)
      return rows.map(toPayoutAccountView)
    },

    /**
     * Saving verifies first, because the number is the thing that must be right:
     * a typo stored today is a payout to a stranger tomorrow. The vendor's name
     * for the account is preferred over the caller's, and the sandbox cannot
     * refuse an account, so `valid: false` is the only refusal that can happen
     * here — in production it is the one that matters.
     */
    async savePayoutAccount(ownerAddress, input) {
      const verified = await callVendor(() =>
        gaian.verifyAccount({
          country: input.country,
          accountNumber: input.accountNumber,
          code: input.bankCode,
        }),
      )
      if (!verified.valid) {
        throw new AppError(
          400,
          'PAYOUT_ACCOUNT_INVALID',
          'the bank did not recognise this account number',
        )
      }

      const { row, created } = await savePayoutAccountRow(db, {
        ownerAddress,
        country: input.country,
        bankCode: input.bankCode,
        accountNumber: input.accountNumber,
        beneficiaryName: verified.accountName ?? input.beneficiaryName ?? null,
      })

      // The first account a user saves becomes the default: a list with no
      // default would leave "send to my bank" with nothing to send to.
      const count = await listPayoutAccountRows(db, ownerAddress)
      const shouldDefault = input.isDefault === true || count.length === 1
      if (shouldDefault && !row.is_default) {
        const promoted = await setDefaultPayoutAccountRow(db, row.id, ownerAddress)
        return { account: toPayoutAccountView(promoted ?? row), created }
      }
      return { account: toPayoutAccountView(row), created }
    },

    async removePayoutAccount(ownerAddress, id) {
      if (!isUuid(id)) {
        throw new AppError(404, 'PAYOUT_ACCOUNT_NOT_FOUND', 'no saved account with that id')
      }
      const removed = await deletePayoutAccountRow(db, id, ownerAddress)
      if (!removed) {
        throw new AppError(404, 'PAYOUT_ACCOUNT_NOT_FOUND', 'no saved account with that id')
      }
    },

    async makePayoutAccountDefault(ownerAddress, id) {
      if (!isUuid(id)) {
        throw new AppError(404, 'PAYOUT_ACCOUNT_NOT_FOUND', 'no saved account with that id')
      }
      const promoted = await setDefaultPayoutAccountRow(db, id, ownerAddress)
      if (promoted === null) {
        throw new AppError(404, 'PAYOUT_ACCOUNT_NOT_FOUND', 'no saved account with that id')
      }
      return toPayoutAccountView(promoted)
    },

    /**
     * Off-ramp quote: fiat is delivered to a bank account. The beneficiary name
     * stored is the vendor's, from the quote's payout block, because that is the
     * name the payout is made against — the caller's own spelling of it is not
     * authoritative and is deliberately not accepted.
     */
    async sellQuote(ownerAddress, input, network) {
      const user = await requireRampUser(ownerAddress, network)
      const destination = await resolveDestination(ownerAddress, input)
      const quote = await callVendor(() =>
        gaian.quoteDirect({
          userId: user.gaian_user_id,
          accountNumber: destination.accountNumber,
          code: destination.bankCode,
          amount: input.amount,
          country: destination.country,
          chainId: input.chainId ?? STELLAR_CHAIN_ID,
          settlementCurrency: input.settlementCurrency ?? DEFAULT_SETTLEMENT_CURRENCY,
        }),
      )

      const payout = {
        country: quote.qrInfo?.country ?? destination.country,
        bankCode: quote.qrInfo?.bankBin ?? destination.bankCode,
        accountNumber: quote.qrInfo?.accountNumber ?? destination.accountNumber,
        beneficiaryName: quote.qrInfo?.beneficiaryName ?? null,
      }

      await createRampQuote(db, {
        ownerAddress,
        network,
        quoteId: quote.quoteId,
        direction: 'off',
        payout,
        fiatAmount: quote.fiatAmount.toFixed(2),
        fiatCurrency: quote.fiatCurrency,
        settlementAmount: quote.settlementAmount,
        settlementCurrency: quote.settlementCurrency,
        exchangeRate: quote.exchangeRate,
        expiresAt: new Date(quote.expiresAt),
      })

      return {
        quoteId: quote.quoteId,
        direction: 'off' as const,
        fiatAmount: quote.fiatAmount.toFixed(2),
        fiatCurrency: quote.fiatCurrency,
        settlementAmount: quote.settlementAmount,
        settlementCurrency: quote.settlementCurrency,
        exchangeRate: quote.exchangeRate,
        protocolFeeUsd: quote.protocolFeeUsd,
        minimumFeeUsd: quote.minimumFeeUsd,
        expiresAt: quote.expiresAt,
        // The vendor echoes the number back; the browser only ever needs the
        // last four to confirm which account was quoted.
        payout: { ...payout, accountNumber: maskPayoutNumber(payout.accountNumber) },
      }
    },

    async placeOrder(ownerAddress, input, idempotencyKey, network) {
      const requestHash = hashRequest({ quoteId: input.quoteId })

      // Checked before the vendor call, not after: placing an order has side
      // effects and Gaian has no idempotency of its own, so a replay must never
      // leave this process.
      const existing = await findRampOrderByReference(db, ownerAddress, idempotencyKey, network)
      if (existing !== null) {
        return {
          order: toOrderView(replayOrConflict(existing, requestHash, idempotencyKey).record),
          replayed: true,
        }
      }

      await requireRampUser(ownerAddress, network)

      const quote = await findRampQuote(db, input.quoteId, ownerAddress, network)
      if (quote === null) {
        throw new AppError(404, 'RAMP_QUOTE_NOT_FOUND', 'no quote with that id for this caller')
      }
      if (quote.expires_at.getTime() <= Date.now()) {
        throw new AppError(409, 'QUOTE_EXPIRED', 'the quote has expired; request a new one')
      }

      const placed = await callVendor(() => gaian.placeOrder(input.quoteId))

      const { record, replayed } = await createRampOrderIdempotent(db, {
        ownerAddress,
        network,
        gaianOrderId: placed.orderId,
        quoteId: input.quoteId,
        direction: quote.direction,
        payout:
          quote.payout_account_number === null
            ? null
            : {
                country: quote.payout_country!,
                bankCode: quote.payout_bank_code!,
                accountNumber: quote.payout_account_number,
                beneficiaryName: quote.payout_beneficiary_name,
              },
        status: String(placed.status),
        statusLabel: placed.statusLabel,
        fiatAmount: quote.fiat_amount,
        fiatCurrency: quote.fiat_currency,
        settlementAmount: placed.settlementAmount,
        settlementCurrency: placed.settlementCurrency,
        depositAddress: placed.depositAddress,
        memo: placed.memo,
        encodedTransaction: placed.encodedTransaction,
        expiresAt: new Date(placed.expiresAt),
        referenceId: idempotencyKey,
        requestHash,
      })
      return { order: toOrderView(record), replayed }
    },

    /**
     * Verification answers `200` even when it fails, so `verified` decides
     * whether the hash is recorded; the refreshed status decides the order.
     */
    async verify(ownerAddress, id, transactionHash, network) {
      const row = await requireOrder(ownerAddress, id, network)
      const result = await callVendor(() =>
        gaian.verifyOrder({ orderId: row.gaian_order_id, transactionHash }),
      )
      const status = await callVendor(() => gaian.getOrderStatus(row.gaian_order_id))

      const updated = await updateRampOrderStatus(db, {
        gaianOrderId: row.gaian_order_id,
        status: String(status.status),
        statusLabel: status.statusLabel,
        txHash: result.verified ? transactionHash : null,
      })

      return {
        verified: result.verified,
        statusLabel: result.statusLabel,
        message: result.message,
        order: toOrderView(updated ?? row),
      }
    },

    /**
     * The activity feed. It reads stored rows and does not refresh from the
     * vendor: a page of twenty would be twenty vendor calls, and the list is for
     * finding an order, not for watching one. `order()` is where a client polls
     * live status.
     */
    async list(ownerAddress, input, network) {
      const limit = Math.min(Math.max(input.limit ?? DEFAULT_PAGE_SIZE, 1), MAX_PAGE_SIZE)
      const rows = await listRampOrdersForOwner(db, {
        ownerAddress,
        network,
        // One extra row answers "is there another page" without a count query.
        limit: limit + 1,
        direction: input.direction,
        ...(input.cursor === undefined ? {} : { before: decodeCursor(input.cursor) }),
      })

      const page = rows.slice(0, limit)
      const last = page[page.length - 1]
      return {
        orders: page.map(toOrderView),
        nextCursor: rows.length > limit && last !== undefined ? encodeCursor(last) : null,
      }
    },

    async order(ownerAddress, id, network) {
      const row = await requireOrder(ownerAddress, id, network)
      if (isTerminalOrderStatus(Number(row.status))) return toOrderView(row)
      if (Date.now() - row.updated_at.getTime() < ORDER_REFRESH_MS) return toOrderView(row)

      const status = await callVendor(() => gaian.getOrderStatus(row.gaian_order_id))
      const updated = await updateRampOrderStatus(db, {
        gaianOrderId: row.gaian_order_id,
        status: String(status.status),
        statusLabel: status.statusLabel,
      })
      return toOrderView(updated ?? row)
    },
  }
}
