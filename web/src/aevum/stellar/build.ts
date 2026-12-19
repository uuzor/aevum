/**
 * The one place an envelope is assembled.
 *
 * Every builder in this directory produces unsigned XDR and shares these rules:
 * amounts serialise through `toDecimalString` (never grouped), the network
 * passphrase comes from validated config, and a text memo is length-checked in
 * bytes rather than characters.
 */
import { Asset, Memo, TransactionBuilder, type Account, type xdr } from '@stellar/stellar-sdk'
import { networkConfig } from '../network'
import { toDecimalString } from '../money'
import type { AssetRef } from './account'

export interface BuildContext {
  account: Account
  /** Stroops per operation. Callers should pass `getFeeStats().recommended`. */
  fee?: bigint
  memo?: string
  timeoutSeconds?: number
}

export const DEFAULT_TIMEOUT_SECONDS = 120

/** `null` is XLM; anything else is a credit asset identified by code and issuer. */
export function toAsset(ref: AssetRef | null): Asset {
  return ref === null ? Asset.native() : new Asset(ref.code, ref.issuer)
}

export function fromAsset(asset: Asset): AssetRef | null {
  return asset.isNative() ? null : { code: asset.getCode(), issuer: asset.getIssuer() ?? '' }
}

export function assemble(context: BuildContext, operations: xdr.Operation[]): string {
  const builder = new TransactionBuilder(context.account, {
    fee: (context.fee ?? 100n).toString(),
    networkPassphrase: networkConfig().networkPassphrase,
  })
  for (const operation of operations) builder.addOperation(operation)

  if (context.memo !== undefined && context.memo !== '') {
    // Text memos are capped at 28 bytes by the protocol. TextEncoder, not
    // Buffer: this code runs in the browser too.
    if (new TextEncoder().encode(context.memo).length > 28) {
      throw new Error('memo is longer than the 28 bytes a text memo allows')
    }
    builder.addMemo(Memo.text(context.memo))
  }

  return builder
    .setTimeout(context.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS)
    .build()
    .toEnvelope()
    .toXDR('base64')
}

export function assertAmount(stroops: bigint, label: string): bigint {
  if (stroops <= 0n) throw new Error(`${label} must be greater than zero`)
  return stroops
}

export function amountText(stroops: bigint): string {
  return toDecimalString(stroops)
}
