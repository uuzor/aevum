/**
 * The last mile: signed envelopes become ledger entries.
 *
 * Two entry points. `signAndSubmit` takes an XDR that already exists (a ramp
 * order's deposit, a swap the user reviewed). `submitOperations` builds one from
 * operations, pricing it from live fee stats and loading a fresh sequence — so a
 * caller never has to remember either.
 */
import type { Account, xdr } from '@stellar/stellar-sdk'
import { networkConfig } from '../network'
import { assemble, type BuildContext } from './build'
import { getFeeStats } from './fees'
import { server } from './horizon'
import { WalletError, type WalletAdapter } from './wallet'

export interface SubmittedTransaction {
  hash: string
  ledger: number
}

export class HorizonError extends Error {
  readonly status: number
  readonly resultCodes: { transaction?: string; operations?: string[] } | null

  constructor(status: number, message: string, resultCodes: HorizonError['resultCodes']) {
    super(message)
    this.name = 'HorizonError'
    this.status = status
    this.resultCodes = resultCodes
  }
}

export async function signAndSubmit(input: {
  xdr: string
  wallet: WalletAdapter
  horizonUrl?: string
}): Promise<SubmittedTransaction> {
  const signed = await input.wallet.signTransaction(input.xdr)
  const base = (input.horizonUrl ?? networkConfig().horizonUrl).replace(/\/+$/, '')

  const response = await fetch(`${base}/transactions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
    },
    body: new URLSearchParams({ tx: signed }).toString(),
  })

  const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null

  if (!response.ok) {
    const extras = payload?.extras as { result_codes?: HorizonError['resultCodes'] } | undefined
    const detail = typeof payload?.detail === 'string' ? payload.detail : `submission failed with ${response.status}`
    throw new HorizonError(response.status, detail, extras?.result_codes ?? null)
  }

  const hash = payload?.hash
  const ledger = payload?.ledger
  if (typeof hash !== 'string' || typeof ledger !== 'number') {
    throw new WalletError('UNAVAILABLE', 'Horizon accepted the transaction but returned no hash')
  }
  return { hash, ledger }
}

export interface SubmitOptions {
  wallet: WalletAdapter
  /** The signing account, whose sequence number the envelope carries. */
  source: string
  operations: xdr.Operation[]
  memo?: string
  fee?: bigint
  timeoutSeconds?: number
}

/**
 * Everything a builder needs from the network, fetched at the moment of use: a
 * current sequence number and a fee the ledger will actually accept.
 */
export async function prepareContext(
  source: string,
  options: { fee?: bigint; memo?: string; timeoutSeconds?: number } = {},
): Promise<BuildContext> {
  const account = await server().loadAccount(source)
  return {
    // AccountRecord satisfies Account at runtime; the declared type carries a
    // private field the record does not expose.
    account: account as unknown as Account,
    fee: options.fee ?? (await getFeeStats()).recommended,
    ...(options.memo === undefined ? {} : { memo: options.memo }),
    ...(options.timeoutSeconds === undefined ? {} : { timeoutSeconds: options.timeoutSeconds }),
  }
}

/**
 * Builds, signs and submits in one step, for flows with no review screen.
 *
 * The sequence is loaded immediately before signing, which keeps sequential
 * writes safe; two submissions fired in parallel from one account can still
 * collide, and the loser comes back as `tx_bad_seq` — worth a retry, which is
 * why that code is named in `describeHorizonError`.
 */
export async function submitOperations(options: SubmitOptions): Promise<SubmittedTransaction> {
  const context = await prepareContext(options.source, options)
  const xdr = assemble(context, options.operations)
  return signAndSubmit({ xdr, wallet: options.wallet })
}

/** Turns a protocol result code into something a person can act on. */
export function describeHorizonError(error: unknown): string {
  if (!(error instanceof HorizonError)) {
    return error instanceof Error ? error.message : 'transaction failed'
  }

  const code = error.resultCodes?.operations?.find((entry) => entry !== 'op_success') ?? error.resultCodes?.transaction

  switch (code) {
    case 'tx_insufficient_fee':
      return 'the network is busy and the fee was too low — try again'
    case 'tx_bad_seq':
      return 'another transaction from this account landed first — try again'
    case 'tx_too_late':
      return 'the transaction expired before it reached the network — try again'
    case 'tx_insufficient_balance':
      return 'not enough XLM to cover the amount plus the network reserve'
    case 'op_underfunded':
      return 'not enough of that asset to cover the amount'
    case 'op_under_dest_min':
      return 'the price moved past your minimum — quote again'
    case 'op_no_trust':
      return 'the destination has no trustline for this asset'
    case 'op_no_destination':
      return 'the destination account does not exist yet'
    case 'op_low_reserve':
      return 'this would drop the account below its minimum reserve'
    case 'op_line_full':
      return 'the destination trustline cannot hold any more of this asset'
    default:
      return error.message
  }
}
