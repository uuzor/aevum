/**
 * Unsigned builders for moving value. Each returns base64 XDR and never signs:
 * the wallet signs, `execute.ts` submits.
 */
import { Operation, type xdr } from '@stellar/stellar-sdk'
import { assertAmount, assemble, toAsset, type BuildContext } from './build'
import { toDecimalString } from '../money'
import type { AssetRef } from './account'

/** The operation on its own, for callers putting several in one transaction. */
export function paymentOperation(input: {
  destination: string
  asset: AssetRef | null
  amount: bigint
}): xdr.Operation {
  assertAmount(input.amount, 'amount')
  return Operation.payment({
    destination: input.destination,
    asset: toAsset(input.asset),
    amount: toDecimalString(input.amount),
  }) as xdr.Operation
}

/** A direct transfer: same asset in and out. */
export function buildPayment(
  input: BuildContext & { destination: string; asset: AssetRef | null; amount: bigint },
): string {
  return assemble(input, [paymentOperation(input)])
}

/** Sends an exact amount of one asset, delivering at least `destMin` of another. */
export function buildPathPaymentStrictSend(
  input: BuildContext & {
    destination: string
    sendAsset: AssetRef | null
    sendAmount: bigint
    destAsset: AssetRef | null
    destMin: bigint
    path?: AssetRef[]
  },
): string {
  assertAmount(input.sendAmount, 'sendAmount')
  return assemble(input, [
    Operation.pathPaymentStrictSend({
      sendAsset: toAsset(input.sendAsset),
      sendAmount: toDecimalString(input.sendAmount),
      destination: input.destination,
      destAsset: toAsset(input.destAsset),
      destMin: toDecimalString(input.destMin),
      path: (input.path ?? []).map(toAsset),
    }),
  ] as xdr.Operation[])
}

/** Delivers an exact amount, spending at most `sendMax`. */
export function buildPathPaymentStrictReceive(
  input: BuildContext & {
    destination: string
    sendAsset: AssetRef | null
    sendMax: bigint
    destAsset: AssetRef | null
    destAmount: bigint
    path?: AssetRef[]
  },
): string {
  assertAmount(input.destAmount, 'destAmount')
  return assemble(input, [
    Operation.pathPaymentStrictReceive({
      sendAsset: toAsset(input.sendAsset),
      sendMax: toDecimalString(input.sendMax),
      destination: input.destination,
      destAsset: toAsset(input.destAsset),
      destAmount: toDecimalString(input.destAmount),
      path: (input.path ?? []).map(toAsset),
    }),
  ] as xdr.Operation[])
}

/**
 * Opens a trustline. Without one an account cannot hold the asset at all — the
 * issuer's payment to it fails with `op_no_trust`.
 */
export function buildTrustlineChange(input: BuildContext & { asset: AssetRef; limit?: bigint }): string {
  return assemble(input, [
    Operation.changeTrust({
      asset: toAsset(input.asset),
      ...(input.limit === undefined ? {} : { limit: toDecimalString(input.limit) }),
    }),
  ] as xdr.Operation[])
}

/** Removes a trustline, which the protocol only allows at a zero balance. */
export function buildTrustlineRemoval(input: BuildContext & { asset: AssetRef }): string {
  return buildTrustlineChange({ ...input, limit: 0n })
}
