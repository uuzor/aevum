import { Asset, Horizon, Operation, TransactionBuilder } from '@stellar/stellar-sdk'
import type { Transaction } from '@stellar/stellar-sdk'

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
  /** What path finding says this amount buys right now. */
  expectedReceive: string
  /** The floor to put in the transaction. */
  minimumReceive: string
  /** Intermediate assets when the swap is not direct; empty for a direct pair. */
  path: Asset[]
}

const DEFAULT_SLIPPAGE_BPS = 100
const STROOP_DECIMALS = 7

/**
 * Asks Horizon what a strict-send would actually deliver, rather than reading
 * the order book and computing it. The order book reports price as counter per
 * base, which is the opposite of what a caller expects when asking "what does
 * one XLM buy", and getting it backwards produces a fill under `destMin` and a
 * failed transaction. Path finding answers the question that was actually asked.
 *
 * The frontend needs this same call: `GET /paths/strict-send` on Horizon, then
 * the returned `destination_amount` is the quote and its `path` goes into the
 * transaction unchanged.
 */
export async function quoteSwap(server: Horizon.Server, request: SwapRequest): Promise<SwapQuote> {
  const response = await server
    .strictSendPaths(request.send, request.sendAmount, [request.receive])
    .call()

  const best = [...response.records].sort(
    (left, right) => Number(right.destination_amount) - Number(left.destination_amount),
  )[0]
  if (best === undefined) {
    throw new Error(`no path from ${describe(request.send)} to ${describe(request.receive)}`)
  }

  return {
    send: request.send,
    receive: request.receive,
    sendAmount: request.sendAmount,
    expectedReceive: best.destination_amount,
    minimumReceive: applySlippage(best.destination_amount, request.slippageBps ?? DEFAULT_SLIPPAGE_BPS),
    path: (best.path ?? []).map(toAsset),
  }
}

/**
 * Builds the swap unsigned, so a wallet can sign it. The destination is usually
 * the sender: a swap is a payment to yourself in another asset.
 */
export function buildSwapTransaction(input: {
  account: Horizon.AccountResponse
  destination: string
  quote: SwapQuote
  networkPassphrase: string
  fee?: string
  timeoutSeconds?: number
}): Transaction {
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
}

/** Rounds down: `destMin` must be a floor, never rounded up past the fill. */
function applySlippage(amount: string, slippageBps: number): string {
  const scale = 10 ** STROOP_DECIMALS
  const kept = 1 - slippageBps / 10_000
  return (Math.floor(Number(amount) * kept * scale) / scale).toFixed(STROOP_DECIMALS)
}

function toAsset(record: { asset_type: string; asset_code?: string; asset_issuer?: string }): Asset {
  if (record.asset_type === 'native') return Asset.native()
  return new Asset(record.asset_code ?? '', record.asset_issuer ?? '')
}

export function describe(asset: Asset): string {
  return asset.isNative() ? 'XLM' : `${asset.getCode()}:${asset.getIssuer()}`
}
