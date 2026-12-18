/**
 * XLM ↔ USDC on the Stellar DEX, quoted by path finding rather than by reading
 * the order book.
 *
 * The order book reports price as counter-per-base, which is the opposite of
 * "what does one XLM buy"; computing from it inverts the quote and produces a
 * `destMin` above the fill, which fails the transaction. `/paths/strict-send`
 * answers the question actually being asked.
 *
 * Quoting happens here in the browser so a user sees a price before signing;
 * the same call is what `src/stellar/swap.ts` does server-side.
 */
import { Asset, Horizon, Operation, TransactionBuilder } from '@stellar/stellar-sdk'
import { applySlippage, formatAmount, parseAmount, toDecimalString } from '../money'

export interface SwapRequest {
  send: Asset
  receive: Asset
  sendAmount: string
  /** How far the fill may slip below the quote. Defaults to 1%. */
  slippageBps?: number
}

export interface SwapQuote {
  send: Asset
  receive: Asset
  sendAmount: string
  expectedReceive: string
  /** The floor to put in the transaction. */
  minimumReceive: string
  path: Asset[]
}

const DEFAULT_SLIPPAGE_BPS = 100

export async function quoteSwap(server: Horizon.Server, request: SwapRequest): Promise<SwapQuote> {
  const response = await server.strictSendPaths(request.send, request.sendAmount, [request.receive]).call()

  const best = [...response.records].sort((left, right) =>
    Number(right.destination_amount) - Number(left.destination_amount),
  )[0]
  if (best === undefined) {
    throw new Error(`no path from ${describeAsset(request.send)} to ${describeAsset(request.receive)}`)
  }

  const minimum = applySlippage(parseAmount(best.destination_amount), request.slippageBps ?? DEFAULT_SLIPPAGE_BPS)

  return {
    send: request.send,
    receive: request.receive,
    sendAmount: request.sendAmount,
    expectedReceive: best.destination_amount,
    minimumReceive: toDecimalString(minimum),
    path: (best.path ?? []).map(toAsset),
  }
}

/**
 * Unsigned, so the wallet signs it. The destination is usually the sender: a
 * swap is a payment to yourself in another asset.
 */
export function buildSwapTransaction(input: {
  account: Horizon.AccountResponse
  destination: string
  quote: SwapQuote
  networkPassphrase: string
  fee?: string
  timeoutSeconds?: number
}): string {
  return new TransactionBuilder(input.account, {
    fee: input.fee ?? '100000',
    networkPassphrase: input.networkPassphrase,
  })
    .addOperation(
      Operation.pathPaymentStrictSend({
        sendAsset: input.quote.send,
        sendAmount: input.quote.sendAmount,
        destination: input.destination,
        destAsset: input.quote.receive,
        destMin: input.quote.minimumReceive,
        path: input.quote.path,
      }),
    )
    .setTimeout(input.timeoutSeconds ?? 60)
    .build()
    .toEnvelope()
    .toXDR('base64')
}

/** For a UI line like `51.50 USDC`. */
export function describeQuote(quote: SwapQuote): string {
  return `${formatAmount(parseAmount(quote.expectedReceive))} ${quote.receive.getCode()}`
}

function toAsset(record: { asset_type: string; asset_code?: string; asset_issuer?: string }): Asset {
  if (record.asset_type === 'native') return Asset.native()
  return new Asset(record.asset_code ?? '', record.asset_issuer ?? '')
}

export function describeAsset(asset: Asset): string {
  return asset.isNative() ? 'XLM' : `${asset.getCode()}:${asset.getIssuer()}`
}
