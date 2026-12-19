import { GaianClient, GaianError, VerifyVerified } from '@gaian-network/sdk'
import type {
  Bank,
  QuoteDirectRequest,
  QuoteDirectResponse,
  QuoteRequest,
  QuoteResponse,
  SubmitKycRequest,
  User,
  WalletInfo,
} from '@gaian-network/sdk'
import { Networks, TransactionBuilder } from '@stellar/stellar-sdk'
import { BROWSER_USER_AGENT } from './http.ts'
import { IntegrationError } from './errors.ts'

export type StellarNetwork = 'testnet' | 'public'

export interface GaianClientOptions {
  apiKey: string
  secretKey: string
  environment?: 'sandbox' | 'production'
  baseUrl?: string
  network?: StellarNetwork
  fetch?: typeof fetch
}

export interface KycSubmission {
  userId: string
  email: string
  kycStatus: string
}

export interface DecodedDeposit {
  source: string
  destination: string
  amount: string
  assetCode: string
  assetIssuer: string | null
  memo: string | null
  memoType: string
  maxTime: number | null
}

export interface GaianOrder {
  orderId: string
  status: number
  statusLabel: string
  depositAddress: string
  settlementAmount: string
  settlementAmountBaseUnits: string | null
  settlementCurrency: string
  memo: string | null
  expiresAt: string
  /** The transaction the payer must sign. Verified against the fields above. */
  deposit: DecodedDeposit
  /**
   * The unsigned envelope itself. The decoded `deposit` is for checking, not for
   * rebuilding: re-encoding would produce different bytes, and the signature
   * would no longer match the sequence number the vendor expects.
   */
  encodedTransaction: string
}

/** Fields the live API returns but the SDK's `PlaceOrderResponse` omits. */
interface PlaceOrderPayload {
  orderId: string
  status: number
  statusLabel: string
  depositAddress: string
  encodedTransaction: string
  expiresAt: string
  settlementAmount?: string
  settlementAmountBaseUnits?: string
  settlementCurrency?: string
  memo?: string
}

const STELLAR_DECIMALS = 7

export function createGaianClient(options: GaianClientOptions) {
  const network: StellarNetwork = options.network ?? 'testnet'
  const baseFetch = options.fetch ?? fetch

  // Gaian sits behind Cloudflare and rejects the Node user-agent with 403/1010.
  const fetchWithUserAgent: typeof fetch = (input, init = {}) =>
    baseFetch(input, {
      ...init,
      headers: { ...(init.headers ?? {}), 'User-Agent': BROWSER_USER_AGENT },
    })

  const sdk = new GaianClient({
    apiKey: options.apiKey,
    secretKey: options.secretKey,
    environment: options.environment ?? 'sandbox',
    fetch: fetchWithUserAgent,
    ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
  })

  async function wrap<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn()
    } catch (error) {
      throw toIntegrationError(error)
    }
  }

  function unwrap<T>(value: T | null, what: string): T {
    if (value === null || value === undefined) {
      throw new IntegrationError({
        integration: 'gaian',
        code: 'EMPTY_RESPONSE',
        httpStatus: 200,
        message: `Gaian returned no data for ${what}`,
      })
    }
    return value
  }

  const getUserByWallet = async (walletAddress: string): Promise<User> => {
    const res = await wrap(() => sdk.getUserByWallet({ walletAddress }))
    return unwrap(res.data, 'getUserByWallet')
  }

  const createUser = async (): Promise<string> => {
    const res = await wrap(() => sdk.createUser())
    return unwrap(res.data, 'createUser').userId
  }

  async function linkWallet(input: {
    userId: string
    address: string
    chain?: string
  }): Promise<unknown> {
    const res = await wrap(() =>
      sdk.createWallet({
        userId: input.userId,
        address: input.address,
        ...(input.chain === undefined ? {} : { chain: input.chain }),
      }),
    )
    return res.data
  }

  /** Unknown addresses are a normal answer here, not a failure. */
  async function findUserByWallet(walletAddress: string): Promise<string | null> {
    try {
      return (await getUserByWallet(walletAddress)).id
    } catch (error) {
      if (error instanceof IntegrationError && error.code === 'NOT_FOUND') return null
      throw error
    }
  }

  async function listWallets(userId: string): Promise<WalletInfo[]> {
    const res = await wrap(() => sdk.listWallets({ userId }))
    return unwrap(res.data, 'listWallets')
  }

  return {
    getUserByWallet,

    findUserByWallet,

    listWallets,

    createUser,

    linkWallet,

    /**
     * A Stellar address can only ever be linked to one Gaian user, so recover
     * the existing user before creating another one that could never quote.
     * A freshly created user gets the address linked immediately: an unlinked
     * user can be created but can never quote, so it is not a usable state.
     */
    async ensureUserForWallet(
      walletAddress: string,
    ): Promise<{ userId: string; created: boolean; kycStatus?: string }> {
      try {
        const user = await getUserByWallet(walletAddress)
        // Carried out because the caller has to seed its own row with the truth:
        // an address linked to an approved identity must not start as unverified,
        // or the user is told to redo KYC they already passed.
        return { userId: user.id, created: false, kycStatus: user.kycStatus }
      } catch (error) {
        if (!(error instanceof IntegrationError) || error.code !== 'NOT_FOUND') throw error
      }

      const userId = await createUser()
      try {
        await linkWallet({ userId, address: walletAddress })
      } catch (error) {
        // Lost a race with another caller: the address is already linked, so
        // adopt that user instead of leaving an orphan we can never use.
        if (!(error instanceof IntegrationError) || error.code !== 'ALREADY_EXISTS') throw error
        const existing = await getUserByWallet(walletAddress)
        return { userId: existing.id, created: false, kycStatus: existing.kycStatus }
      }
      return { userId, created: true }
    },

    /**
     * Hosted Didit session URL. `callbackUrl` is required here even though the
     * SDK marks it optional: omitting it makes the SDK sign a body of `{}` that
     * the gateway canonicalises to an empty string, and the call fails with a
     * misleading `401 Signature verification failed`.
     */
    async generateKycLink(input: { userId: string; callbackUrl: string }): Promise<{ url: string }> {
      const res = await wrap(() => sdk.generateKycLink(input))
      return { url: unwrap(res.data, 'generateKycLink').url }
    },

    async submitKyc(input: SubmitKycRequest): Promise<KycSubmission> {
      const res = await wrap(() => sdk.submitKyc(input))
      const data = unwrap(res.data, 'submitKyc')
      return { userId: data.userId, email: data.email, kycStatus: data.kycStatus }
    },

    async getUser(userId: string): Promise<User> {
      const res = await wrap(() => sdk.getUserById({ userId }))
      return unwrap(res.data, 'getUserById')
    },

    async getMarkets(userId: string): Promise<Record<string, { status: string }>> {
      const res = await wrap(() => sdk.getMarkets({ userId }))
      const data = unwrap(res.data, 'getMarkets')
      return (data.markets ?? {}) as Record<string, { status: string }>
    },

    async parseQr(input: { qrString: string; country?: string }): Promise<unknown> {
      const res = await wrap(() => sdk.parseQr(input))
      return unwrap(res.data, 'parseQr')
    },

    /** `amount` is in the QR's fiat currency (e.g. VND), not USDC. */
    async quote(input: QuoteRequest): Promise<QuoteResponse> {
      const res = await wrap(() => sdk.quote(input))
      return unwrap(res.data, 'quote')
    },

    async placeOrder(quoteId: string): Promise<GaianOrder> {
      const res = await wrap(() => sdk.placeOrder({ quoteId }))
      const payload = unwrap(res.data, 'placeOrder') as unknown as PlaceOrderPayload
      const deposit = decodeDepositTransaction(payload.encodedTransaction, network)
      assertDepositMatches(payload, deposit)

      return {
        orderId: payload.orderId,
        status: payload.status,
        statusLabel: payload.statusLabel,
        depositAddress: payload.depositAddress,
        settlementAmount: payload.settlementAmount ?? deposit.amount,
        settlementAmountBaseUnits: payload.settlementAmountBaseUnits ?? null,
        settlementCurrency: payload.settlementCurrency ?? deposit.assetCode,
        memo: payload.memo ?? deposit.memo,
        expiresAt: payload.expiresAt,
        deposit,
        encodedTransaction: payload.encodedTransaction,
      }
    },

    /**
     * The API answers `200` even when verification fails, so a resolved promise
     * proves nothing — check `verified`.
     */
    async verifyOrder(input: { orderId: string; transactionHash: string }): Promise<{
      verified: boolean
      statusLabel: string
      message: string
    }> {
      const res = await wrap(() => sdk.verifyOrder(input))
      const data = unwrap(res.data, 'verifyOrder')
      return {
        verified: data.status === VerifyVerified,
        statusLabel: data.statusLabel,
        message: data.message,
      }
    },

    async getOrderStatus(orderId: string): Promise<{ status: number; statusLabel: string }> {
      const res = await wrap(() => sdk.getOrderStatus({ orderId }))
      const data = unwrap(res.data, 'getOrderStatus') as { status: number; statusLabel: string }
      return { status: data.status, statusLabel: data.statusLabel }
    },

    /**
     * Direct-bank-transfer quote: the caller names a bank account instead of
     * scanning a QR, and the fiat side is delivered to it. Gaian documents this
     * endpoint as production-only, and its sandbox answers `502` for the bank
     * list while still quoting PH payouts — so availability is a vendor fact,
     * not something this client can assume.
     */
    async quoteDirect(input: QuoteDirectRequest): Promise<QuoteDirectResponse> {
      const res = await wrap(() => sdk.quoteDirect(input))
      return unwrap(res.data, 'quoteDirect')
    },

    /**
     * A rejected account number is `200` with `valid: false`, not an error, so
     * the flag is returned and the caller decides.
     */
    async verifyAccount(input: {
      country: string
      accountNumber: string
      code: string
    }): Promise<{ valid: boolean; accountName: string | null }> {
      const res = await wrap(() => sdk.verifyAccount(input))
      const data = unwrap(res.data, 'verifyAccount')
      return { valid: data.valid, accountName: data.accountName }
    },

    async listBanks(country: string): Promise<Bank[]> {
      const res = await wrap(() => sdk.listBanks({ country }))
      const data = unwrap(res.data, 'listBanks')
      return data.banks ?? []
    },
  }
}

export type GaianClientApi = ReturnType<typeof createGaianClient>

/**
 * Decodes the deposit transaction Gaian builds, so the API layer can show the
 * user exactly what they are about to sign without parsing XDR itself.
 */
export function decodeDepositTransaction(
  xdr: string,
  network: StellarNetwork = 'testnet',
): DecodedDeposit {
  const passphrase = network === 'public' ? Networks.PUBLIC : Networks.TESTNET
  const parsed = TransactionBuilder.fromXDR(xdr, passphrase)
  const tx = 'innerTransaction' in parsed ? parsed.innerTransaction : parsed

  const payment = tx.operations.find((operation) => operation.type === 'payment')
  if (payment === undefined || payment.type !== 'payment') {
    throw new IntegrationError({
      integration: 'gaian',
      code: 'NOT_A_PAYMENT',
      httpStatus: 0,
      message: 'deposit transaction contains no payment operation',
    })
  }

  const memoType = tx.memo.type
  const maxTime = tx.timeBounds?.maxTime

  return {
    source: tx.source,
    destination: payment.destination,
    amount: payment.amount,
    assetCode: payment.asset.getCode(),
    assetIssuer: 'issuer' in payment.asset ? String(payment.asset.issuer) : null,
    memo: decodeMemo(tx.memo),
    memoType,
    maxTime: maxTime === undefined ? null : Number(maxTime),
  }
}

/**
 * `fromXDR` hands back text memos as raw bytes, so a naive `String()` yields
 * "50,50,102,..." instead of "22f68c1bb870" and every deposit check fails.
 */
function decodeMemo(memo: { type: string; value: unknown }): string | null {
  if (memo.type === 'none') return null

  if (memo.value instanceof Uint8Array) {
    return Buffer.from(memo.value).toString(memo.type === 'hash' ? 'hex' : 'utf8')
  }

  return String(memo.value)
}

/**
 * Never hand a user a transaction we have not checked against what the gateway
 * said it would be. A mismatch means the deposit instruction was tampered with
 * or the API changed shape, and either way signing it would lose funds.
 */
function assertDepositMatches(payload: PlaceOrderPayload, deposit: DecodedDeposit): void {
  const mismatch = (field: string, expected: string, actual: string): IntegrationError =>
    new IntegrationError({
      integration: 'gaian',
      code: 'DEPOSIT_MISMATCH',
      httpStatus: 0,
      message: `deposit transaction ${field} mismatch: expected ${expected}, got ${actual}`,
    })

  if (deposit.destination !== payload.depositAddress) {
    throw mismatch('destination', payload.depositAddress, deposit.destination)
  }

  if (payload.settlementAmount !== undefined && !sameDecimal(deposit.amount, payload.settlementAmount)) {
    throw mismatch('amount', payload.settlementAmount, deposit.amount)
  }

  if (payload.settlementCurrency !== undefined && deposit.assetCode !== payload.settlementCurrency) {
    throw mismatch('asset', payload.settlementCurrency, deposit.assetCode)
  }

  if (payload.memo !== undefined && payload.memo !== '' && deposit.memo !== payload.memo) {
    throw mismatch('memo', payload.memo, String(deposit.memo))
  }
}

function sameDecimal(left: string, right: string): boolean {
  return toScaled(left) === toScaled(right)
}

function toScaled(value: string, decimals = STELLAR_DECIMALS): bigint {
  const [whole = '0', fraction = ''] = value.split('.')
  const padded = (fraction + '0'.repeat(decimals)).slice(0, decimals)
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(padded === '' ? '0' : padded)
}

function toIntegrationError(error: unknown): IntegrationError {
  if (error instanceof IntegrationError) return error

  if (error instanceof GaianError) {
    return new IntegrationError({
      integration: 'gaian',
      code: String(error.code ?? 'UNKNOWN'),
      httpStatus: error.statusCode ?? 0,
      message: error.message,
      details: (error as { details?: unknown }).details,
    })
  }

  return new IntegrationError({
    integration: 'gaian',
    code: 'UNKNOWN',
    httpStatus: 0,
    message: error instanceof Error ? error.message : String(error),
  })
}
