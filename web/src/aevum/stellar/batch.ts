/**
 * One payment to many people, as one Stellar transaction.
 *
 * Stellar carries up to 100 operations in a transaction and they commit
 * together or not at all, so a batch needs no contract: the same `payment` op
 * that pays one recipient is repeated, and the fee is a hundredth of an XLM per
 * operation. That atomicity is also the risk — one recipient who cannot receive
 * rolls the whole thing back — so every destination is checked before the wallet
 * is asked to sign, not after.
 *
 * Duplicate addresses are merged rather than paid twice: two rows to the same
 * person is almost always a typo, and merging pays the same total in fewer
 * operations. Nothing is lost either way, since the recipient sees one credit.
 */
import { StrKey } from '@stellar/stellar-sdk'
import {
  assertCanSpend,
  assertDestinationCanReceive,
  InsufficientFundsError,
  loadAccount,
  MIN_ACCOUNT_BALANCE,
  type AccountState,
  type AssetRef,
} from './account'
import { createAccountOperation } from './agents'
import { prepareContext, submitOperations, type SubmittedTransaction } from './execute'
import { paymentOperation } from './payments'
import type { WalletAdapter } from './wallet'

/**
 * The UI's cap. The protocol allows 100 operations, but a remittance screen with
 * 100 rows is a spreadsheet, and every extra row is another chance to sign
 * something wrong. Ten times the protocol headroom is not needed here.
 */
export const MAX_BATCH_RECIPIENTS = 20

/** What a single transaction can carry, whatever the UI allows. */
export const PROTOCOL_MAX_OPERATIONS = 100

export interface BatchRecipient {
  destination: string
  amount: bigint
}

export interface BatchTransferInput {
  from: string
  wallet: WalletAdapter
  asset: AssetRef | null
  recipients: BatchRecipient[]
  memo?: string
}

export interface BatchTransferResult extends SubmittedTransaction {
  /** Recipients actually paid, after duplicates were merged. */
  paid: BatchRecipient[]
  /** Sum of `paid`, which is what left the wallet. */
  total: bigint
  /** Destinations that were not on the ledger and were opened by this transaction. */
  created: string[]
}

/** Sums repeated addresses, keeping the order they first appeared in. */
export function mergeRecipients(recipients: BatchRecipient[]): BatchRecipient[] {
  const merged = new Map<string, bigint>()
  for (const recipient of recipients) {
    const destination = recipient.destination.trim()
    merged.set(destination, (merged.get(destination) ?? 0n) + recipient.amount)
  }
  return [...merged].map(([destination, amount]) => ({ destination, amount }))
}

/**
 * Checks every row before anything is signed. The first problem stops the batch,
 * and the message names the row so the screen can point at it.
 */
export function checkRecipients(input: {
  from: string
  asset: AssetRef | null
  recipients: BatchRecipient[]
}): void {
  const recipients = mergeRecipients(input.recipients)
  if (recipients.length === 0) throw new Error('add at least one recipient')
  if (recipients.length > MAX_BATCH_RECIPIENTS) {
    throw new Error(`one transaction carries at most ${MAX_BATCH_RECIPIENTS} recipients`)
  }
  if (recipients.length > PROTOCOL_MAX_OPERATIONS) {
    throw new Error(`Stellar allows ${PROTOCOL_MAX_OPERATIONS} operations in a transaction`)
  }
  for (const [index, recipient] of recipients.entries()) {
    const label = `recipient ${index + 1}`
    if (!StrKey.isValidEd25519PublicKey(recipient.destination)) {
      throw new Error(`${label}: not a Stellar account address`)
    }
    if (recipient.destination === input.from) {
      throw new Error(`${label}: that is this wallet's own address`)
    }
    if (recipient.amount <= 0n) {
      throw new Error(`${label}: amount has to be greater than zero`)
    }
  }
}

export async function submitBatchTransfer(input: BatchTransferInput): Promise<BatchTransferResult> {
  checkRecipients(input)
  const recipients = mergeRecipients(input.recipients)

  const [source, context, ...destinations] = await Promise.all([
    loadAccount(input.from),
    prepareContext(input.from, input.memo === undefined ? {} : { memo: input.memo }),
    ...recipients.map((recipient) => loadAccount(recipient.destination)),
  ])

  const operations = recipients.map((recipient, index) => {
    const state = destinations[index] as AccountState
    const label = `${recipient.destination.slice(0, 6)}…${recipient.destination.slice(-4)}`

    // An address that is not on the ledger cannot receive a payment: only a
    // create can reach it, only XLM can pay for one, and it must arrive holding
    // its own reserve.
    if (!state.exists) {
      if (input.asset !== null) {
        throw new InsufficientFundsError(
          `${label} is not on the ledger yet, so it cannot hold ${input.asset.code} — send it XLM first`,
        )
      }
      if (recipient.amount < MIN_ACCOUNT_BALANCE) {
        throw new InsufficientFundsError(`${label} is new, so it needs at least 1 XLM to open`)
      }
      return createAccountOperation({
        destination: recipient.destination,
        startingBalance: recipient.amount,
      })
    }

    assertDestinationCanReceive(state, input.asset)
    return paymentOperation({
      destination: recipient.destination,
      asset: input.asset,
      amount: recipient.amount,
    })
  })

  const total = recipients.reduce((sum, recipient) => sum + recipient.amount, 0n)
  const fee = context.fee ?? 0n
  assertCanSpend(source, {
    asset: input.asset,
    amount: total,
    // The envelope's fee is per operation, so the total cost is that times the
    // number of operations.
    fee: fee * BigInt(operations.length),
  })

  const submitted = await submitOperations({
    source: input.from,
    wallet: input.wallet,
    operations,
    ...(input.memo === undefined ? {} : { memo: input.memo }),
    fee,
  })

  return {
    ...submitted,
    paid: recipients,
    total,
    created: destinations
      .map((state, index) => (state.exists ? null : (recipients[index]?.destination ?? null)))
      .filter((address): address is string => address !== null),
  }
}
