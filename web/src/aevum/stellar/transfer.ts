/**
 * The one write path for moving value between accounts: read both sides, decide
 * what the network can actually do with this payment, and only then ask for a
 * signature.
 *
 * The decision belongs here rather than in a hook, because the interesting case
 * — an address that is not on the ledger yet — is a different Stellar operation,
 * and a script or a test has to be able to reach the same code the page runs.
 */
import {
  assertCanSpend,
  assertDestinationCanReceive,
  InsufficientFundsError,
  loadAccount,
  MIN_ACCOUNT_BALANCE,
  type AssetRef,
} from './account'
import { buildCreateAccount } from './agents'
import { prepareContext, signAndSubmit, type SubmittedTransaction } from './execute'
import { buildPayment } from './payments'
import type { WalletAdapter } from './wallet'

export interface TransferInput {
  from: string
  wallet: WalletAdapter
  destination: string
  asset: AssetRef | null
  amount: bigint
  memo?: string
}

export interface TransferResult extends SubmittedTransaction {
  /** True when the destination did not exist and the transfer opened it. */
  createdAccount: boolean
}

export async function submitTransfer(input: TransferInput): Promise<TransferResult> {
  const [source, destination, context] = await Promise.all([
    loadAccount(input.from),
    loadAccount(input.destination),
    prepareContext(input.from, { memo: input.memo }),
  ])

  // A payment to an address that is not on the ledger fails with
  // `op_no_destination` after the signature. Only a create can reach one, only
  // XLM can pay for it, and it has to carry the account's own reserve.
  const createsAccount = !destination.exists
  if (createsAccount) {
    if (input.asset !== null) {
      throw new InsufficientFundsError(
        `this address is not on the ledger yet, so it cannot hold ${input.asset.code} — send it XLM first`,
      )
    }
    if (input.amount < MIN_ACCOUNT_BALANCE) {
      throw new InsufficientFundsError('a new account has to start with at least 1 XLM')
    }
  } else {
    assertDestinationCanReceive(destination, input.asset)
  }
  assertCanSpend(source, { asset: input.asset, amount: input.amount, fee: context.fee ?? 0n })

  const xdr = createsAccount
    ? buildCreateAccount({ ...context, destination: input.destination, startingBalance: input.amount })
    : buildPayment({ ...context, destination: input.destination, asset: input.asset, amount: input.amount })

  const submitted = await signAndSubmit({ xdr, wallet: input.wallet })
  return { ...submitted, createdAccount: createsAccount }
}
