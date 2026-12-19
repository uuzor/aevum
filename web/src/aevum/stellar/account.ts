/**
 * Account state: what an address holds, and whether it can pay.
 *
 * Horizon is the source of truth for balances; the API is not consulted at all.
 * A 404 is not an error here — an address that has never been funded is a
 * normal state, and the UI needs to say "fund this" rather than show a failure.
 */
import { StrKey } from '@stellar/stellar-sdk'
import { DECIMALS, parseAmount } from '../money'
import { isNotFound, server } from './horizon'

export interface AssetRef {
  code: string
  issuer: string
}

export interface AssetBalance {
  /** `null` for XLM. */
  asset: AssetRef | null
  balance: bigint
  limit: bigint | null
  authorized: boolean
}

export interface AccountState {
  address: string
  exists: boolean
  sequence: string
  subentryCount: number
  balances: AssetBalance[]
  /** XLM in stroops, for reserve and fee maths. */
  xlm: bigint
}

/** Base reserve is 0.5 XLM, and an account holds two plus one per subentry. */
const BASE_RESERVE = 5_000_000n

export function nativeReserve(subentryCount: number): bigint {
  return BASE_RESERVE * BigInt(2 + subentryCount)
}

/** A new account must be born holding its own two base reserves: 1 XLM. */
export const MIN_ACCOUNT_BALANCE = BASE_RESERVE * 2n

interface HorizonBalance {
  asset_type: string
  balance: string
  limit?: string
  is_authorized?: boolean
  asset_code?: string
  asset_issuer?: string
}

export async function loadAccount(address: string): Promise<AccountState> {
  if (!StrKey.isValidEd25519PublicKey(address)) {
    throw new Error(`not a Stellar account id: ${address}`)
  }

  try {
    const account = await server().accounts().accountId(address).call()
    const raw = (account.balances ?? []) as unknown as HorizonBalance[]

    const balances: AssetBalance[] = raw.map((entry) => ({
      asset:
        entry.asset_type === 'native'
          ? null
          : { code: entry.asset_code ?? '', issuer: entry.asset_issuer ?? '' },
      balance: parseAmount(entry.balance),
      limit: entry.limit === undefined ? null : parseAmount(entry.limit),
      authorized: entry.is_authorized !== false,
    }))

    return {
      address,
      exists: true,
      sequence: account.sequence,
      subentryCount: Number(account.subentry_count ?? 0),
      balances,
      xlm: balances.find((entry) => entry.asset === null)?.balance ?? 0n,
    }
  } catch (cause) {
    if (isNotFound(cause)) {
      return { address, exists: false, sequence: '0', subentryCount: 0, balances: [], xlm: 0n }
    }
    throw cause
  }
}

export function findBalance(state: AccountState, asset: AssetRef | null): bigint {
  return state.balances.find((entry) => sameAsset(entry.asset, asset))?.balance ?? 0n
}

export function hasTrustline(state: AccountState, asset: AssetRef): boolean {
  return state.balances.some((entry) => sameAsset(entry.asset, asset) && entry.authorized)
}

export function sameAsset(left: AssetRef | null, right: AssetRef | null): boolean {
  if (left === null || right === null) return left === right
  return left.code === right.code && left.issuer === right.issuer
}

/**
 * Checks the receiving side. A payment to an unfunded account, or to one with no
 * trustline for the asset, fails on the network after the sender has signed.
 */
export function assertDestinationCanReceive(state: AccountState, asset: AssetRef | null): void {
  if (!state.exists) {
    throw new InsufficientFundsError('the recipient account does not exist yet — it needs XLM first')
  }
  if (asset !== null && !hasTrustline(state, asset)) {
    throw new InsufficientFundsError(`the recipient has no trustline for ${asset.code}`)
  }
}

export class InsufficientFundsError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InsufficientFundsError'
  }
}

/**
 * Checks a spend before it is signed. Stellar fails this transaction anyway
 * (`op_underfunded`), but only after the user has approved a signature — and a
 * failure on XLM that ignores the reserve requirement is the common mistake.
 */
export function assertCanSpend(
  state: AccountState,
  input: { asset: AssetRef | null; amount: bigint; fee: bigint; trustline?: boolean },
): void {
  if (!state.exists) throw new InsufficientFundsError('this account is not funded yet')

  const available = findBalance(state, input.asset)
  if (input.asset !== null && !hasTrustline(state, input.asset)) {
    throw new InsufficientFundsError(`no trustline for ${input.asset.code}`)
  }

  const needed = input.amount + (input.asset === null ? input.fee + nativeReserve(state.subentryCount) : input.fee)
  if (available < needed) {
    const shortfall = needed - available
    throw new InsufficientFundsError(
      `insufficient ${input.asset?.code ?? 'XLM'}: short by ${(Number(shortfall) / 10 ** DECIMALS).toFixed(2)}`,
    )
  }
}
