import { existsSync, readFileSync } from 'node:fs'
import { Asset, Horizon, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk'
import type { Database } from '../db/client.ts'
import { markWalletFunded } from '../db/repositories/wallets.ts'
import type { WalletRow } from '../db/types.ts'
import { WalletError } from './errors.ts'

/**
 * Stellar charges a base reserve per account and another half XLM per trustline,
 * and Fystack does not pay either: a freshly created wallet has an address but
 * no account, so it cannot receive a cent until someone funds it. That someone
 * is us, and forgetting it fails silently for exactly the users who have not
 * deposited yet.
 */
export const BASE_RESERVE_XLM = 1
export const TRUSTLINE_RESERVE_XLM = 0.5
/** Base plus one trustline: enough to exist and hold USDC, no more. */
export const DEFAULT_RESERVE_XLM = BASE_RESERVE_XLM + TRUSTLINE_RESERVE_XLM

export interface FundResult {
  address: string
  /** True when the account already existed, so nothing was sent. */
  alreadyFunded: boolean
  amountXlm: string | null
  txHash: string | null
  /** Balance the account holds after funding, read back from Horizon. */
  balanceXlm: string | null
}

export interface ReserveFunder {
  /** Creates the account if it is missing. Idempotent, and safe to re-run. */
  fund(address: string, opts?: { amountXlm?: string }): Promise<FundResult>
  /** Funds a wallet row that is ready but has no reserve recorded yet. */
  fundWallet(wallet: WalletRow, opts?: { amountXlm?: string }): Promise<FundResult>
  /** Address of the account paying reserves, for the ops dashboard. */
  payerAddress(): string
}

export interface ReserveFunderDeps {
  db: Database
  horizonUrl?: string
  /** Secret of the account paying reserves. Falls back to the CLI payer key file. */
  payerSecret?: string
  /** Path to the keypair file written by `scripts/stellar_payer.ts`. */
  payerKeyPath?: string
  networkPassphrase?: string
}

const PAYER_KEY_PATH = 'secrets/stellar-payer.json'

function loadPayerSecret(deps: ReserveFunderDeps): string {
  const fromEnv = deps.payerSecret ?? process.env.STELLAR_FUNDER_SECRET ?? process.env.STELLAR_PAYER_SECRET
  if (fromEnv !== undefined && fromEnv.trim() !== '') return fromEnv.trim()

  // Testnet convenience: the same key the paid-leg script funds from friendbot.
  const path = deps.payerKeyPath ?? PAYER_KEY_PATH
  if (existsSync(path)) {
    const stored = JSON.parse(readFileSync(path, 'utf8')) as { secret?: string }
    if (typeof stored.secret === 'string' && stored.secret !== '') return stored.secret
  }

  throw new WalletError(
    'FUNDER_UNAVAILABLE',
    'no reserve payer configured: set STELLAR_FUNDER_SECRET or run npm run stellar:payer',
  )
}

export function createReserveFunder(deps: ReserveFunderDeps): ReserveFunder {
  const horizon = new Horizon.Server(
    deps.horizonUrl ?? process.env.STELLAR_HORIZON_URL ?? 'https://horizon-testnet.stellar.org',
    { allowHttp: (deps.horizonUrl ?? process.env.STELLAR_HORIZON_URL ?? '').startsWith('http://') },
  )
  const passphrase =
    deps.networkPassphrase ?? process.env.STELLAR_NETWORK_PASSPHRASE ?? Networks.TESTNET

  let cachedPayer: Keypair | null = null
  const payer = (): Keypair => {
    if (cachedPayer === null) cachedPayer = Keypair.fromSecret(loadPayerSecret(deps))
    return cachedPayer
  }

  async function balanceOf(address: string): Promise<string | null> {
    try {
      const account = await horizon.accounts().accountId(address).call()
      const native = (account.balances ?? []).find((entry) => entry.asset_type === 'native')
      return native?.balance ?? null
    } catch {
      // 404 means the account does not exist, which is the case this exists for.
      return null
    }
  }

  async function fund(address: string, opts: { amountXlm?: string } = {}): Promise<FundResult> {
    const existing = await balanceOf(address)
    if (existing !== null) {
      return { address, alreadyFunded: true, amountXlm: null, txHash: null, balanceXlm: existing }
    }

    const amount = opts.amountXlm ?? DEFAULT_RESERVE_XLM.toString()
    const source = payer()

    const account = await horizon.loadAccount(source.publicKey())
    const transaction = new TransactionBuilder(account, {
      fee: '100000',
      networkPassphrase: passphrase,
    })
      .addOperation(Operation.createAccount({ destination: address, startingBalance: amount }))
      .setTimeout(60)
      .build()

    transaction.sign(source)
    const submitted = await horizon.submitTransaction(transaction)

    return {
      address,
      alreadyFunded: false,
      amountXlm: amount,
      txHash: submitted.hash,
      balanceXlm: await balanceOf(address),
    }
  }

  return {
    fund,

    async fundWallet(wallet, opts = {}) {
      if (wallet.address === null) {
        throw new WalletError('WALLET_PENDING', 'wallet has no address yet')
      }
      if (wallet.reserve_funded_at !== null) {
        return {
          address: wallet.address,
          alreadyFunded: true,
          amountXlm: wallet.reserve_xlm,
          txHash: wallet.funding_tx_hash,
          balanceXlm: await balanceOf(wallet.address),
        }
      }

      const result = await fund(wallet.address, opts)
      if (!result.alreadyFunded || result.txHash !== null) {
        await markWalletFunded(deps.db, {
          id: wallet.id,
          amountXlm: result.amountXlm ?? (wallet.reserve_xlm ?? DEFAULT_RESERVE_XLM.toString()),
          txHash: result.txHash,
        })
      }
      return result
    },

    payerAddress: () => payer().publicKey(),
  }
}

/** Kept for callers that only need to know the asset a trustline would hold. */
export function usdcAsset(issuer: string): Asset {
  return new Asset('USDC', issuer)
}
