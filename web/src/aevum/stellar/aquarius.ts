/**
 * Aquarius as a second swap engine, with our cut taken out of the output.
 *
 * The SDEX path payment in `swap.ts` has no fee hook: a classic operation cannot
 * charge one, so a swap that way earns nothing. Aquarius does have one. A
 * provider-fee collector is a small contract deployed once from their factory
 * (see `scripts/aqua_collector.ts`); every swap routed through it leaves
 * `feeFraction / feeDenominator` of the output in the collector, claimable by the
 * operator to a destination baked in at deploy time.
 *
 * Two facts make this fit a Cavos wallet rather than a bot:
 *
 * 1. The SDK's `Signer` accepts a wallet-shaped object — `publicKey()` plus
 *    `sign(xdr)` — so the key never leaves the wallet and no `secret()` is
 *    required.
 * 2. Its authorization entries are `sorobanCredentialsSourceAccount`, which the
 *    envelope signature satisfies. A wallet that only signs envelopes (no
 *    detached Soroban auth entries) therefore works unchanged.
 *
 * The quote it returns is already net of the fee, so `amountOut` is what the
 * user receives and the difference from the gross is ours.
 */
import type { Asset as SdkAsset, Quote, Signer } from '@aquariusdefi/sdk'

import { env } from '../env'
import { toDecimalString } from '../money'
import { networkConfig } from '../network'
import type { AssetRef } from './account'
import type { SwapQuote, SwapResult } from './swap'
import type { WalletAdapter } from './wallet'

/** Basis points, matching the `feeDenominator` the collector is deployed with. */
const DENOMINATOR = 10_000

export interface AquaFee {
  /** The provider-fee collector, which is what `ProviderFeeConfig` wants. */
  contractId: string
  feeFraction: number
  feeDenominator: number
}

/** Null when no collector is configured, which switches Aquarius routing off entirely. */
export function aquaFee(): AquaFee | null {
  const { collector, feeBps } = env.aqua
  if (collector === null) return null
  return { contractId: collector, feeFraction: feeBps, feeDenominator: DENOMINATOR }
}

export function aquaConfigured(): boolean {
  return env.aqua.collector !== null
}

/** Our share of the fee in basis points, for the screen. Zero when fees are off. */
export function aquaFeeBps(): number {
  return aquaFee()?.feeFraction ?? 0
}

type Sdk = typeof import('@aquariusdefi/sdk')

function toSdkAsset(sdk: Sdk, asset: AssetRef | null): SdkAsset {
  return asset === null ? sdk.Asset.native() : sdk.Asset.classic(asset.code, asset.issuer)
}

function sdkSigner(wallet: WalletAdapter, address: string): Signer {
  return {
    publicKey: () => address,
    sign: (xdr: string) => wallet.signTransaction(xdr),
  }
}

async function client(signer?: Signer) {
  const sdk = await import('@aquariusdefi/sdk')
  const network = networkConfig().key
  return {
    sdk,
    aqua: new sdk.AquariusClient(signer === undefined ? { network } : { network, signer }),
  }
}

export interface AquaQuoteView {
  amountIn: bigint
  /** Net of our fee: what the account actually receives. */
  amountOut: bigint
  minimumOut: bigint
  /** The output our collector keeps, computed from the net and the fraction. */
  feeAmount: bigint
  route: string[]
  quote: Quote
}

/**
 * The collector takes `f / d` of the gross output, so the net we are quoted is
 * `gross * (d - f) / d`. Inverting that with a ceiling keeps our displayed fee
 * from understating by a stroop.
 */
function feeOn(net: bigint, fee: AquaFee): bigint {
  const d = BigInt(fee.feeDenominator)
  const f = BigInt(fee.feeFraction)
  const rest = d - f
  if (rest <= 0n) return 0n
  const gross = (net * d + rest - 1n) / rest
  return gross - net
}

/** Null when there is no Aquarius route, which is a normal answer for a thin pair. */
export async function quoteAquarius(input: {
  send: AssetRef | null
  receive: AssetRef | null
  sendAmount: bigint
  slippageBps: number
}): Promise<AquaQuoteView | null> {
  const fee = aquaFee()
  if (fee === null) return null

  const { sdk, aqua } = await client()
  try {
    const quote = await aqua.quote({
      from: toSdkAsset(sdk, input.send),
      to: toSdkAsset(sdk, input.receive),
      amountIn: input.sendAmount,
      slippage: input.slippageBps / DENOMINATOR,
      ...(fee.feeFraction === 0 ? {} : { providerFee: fee }),
    })
    return {
      amountIn: quote.amountIn,
      amountOut: quote.amountOut,
      minimumOut: quote.guard,
      feeAmount: fee.feeFraction === 0 ? 0n : feeOn(quote.amountOut, fee),
      route: quote.route,
      quote,
    }
  } catch {
    return null
  }
}

/**
 * Re-quotes and executes through the collector. It does not trust the quote on
 * screen: the envelope that gets signed is priced now, and `guard` is the floor.
 */
export async function submitAquariusSwap(input: {
  wallet: WalletAdapter
  source: string
  send: AssetRef | null
  receive: AssetRef | null
  sendAmount: bigint
  slippageBps: number
}): Promise<SwapResult> {
  const fee = aquaFee()
  if (fee === null) throw new Error('Aquarius is not configured: set NEXT_PUBLIC_AQUA_FEE_COLLECTOR')

  const { sdk, aqua } = await client(sdkSigner(input.wallet, input.source))
  const quote = await aqua.quote({
    from: toSdkAsset(sdk, input.send),
    to: toSdkAsset(sdk, input.receive),
    amountIn: input.sendAmount,
    slippage: input.slippageBps / DENOMINATOR,
    ...(fee.feeFraction === 0 ? {} : { providerFee: fee }),
  })
  const receipt = await quote.execute()

  const swapQuote: SwapQuote = {
    send: input.send,
    receive: input.receive,
    sendAmount: toDecimalString(quote.amountIn),
    expectedReceive: toDecimalString(quote.amountOut),
    minimumReceive: toDecimalString(quote.guard),
    path: [],
  }

  return {
    hash: receipt.txHash,
    ledger: await ledgerOf(receipt.txHash),
    quote: swapQuote,
    sent: receipt.amountIn,
    received: receipt.amountOut,
  }
}

/** The SDK reports the hash; the ledger number comes from Horizon, like every other receipt. */
async function ledgerOf(hash: string): Promise<number> {
  const base = networkConfig().horizonUrl.replace(/\/+$/, '')
  const response = await fetch(`${base}/transactions/${hash}`, { headers: { accept: 'application/json' } })
  if (!response.ok) throw new Error(`swap landed but Horizon did not return ${hash}`)
  const payload = (await response.json()) as { ledger?: number }
  if (typeof payload.ledger !== 'number') throw new Error(`swap ${hash} has no ledger in its Horizon record`)
  return payload.ledger
}
