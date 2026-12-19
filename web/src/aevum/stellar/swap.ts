/**
 * Swaps on the Stellar DEX, quoted by path finding rather than by reading the
 * order book.
 *
 * The order book reports price as counter-per-base, which is the opposite of
 * "what does one XLM buy"; computing from it inverts the quote and produces a
 * `destMin` above the fill, which fails the transaction. `/paths/strict-send`
 * answers the question actually being asked.
 *
 * A swap is a path payment to yourself: the destination is pinned to the source
 * here, not passed in, because a caller that forgets is gifting the output.
 */
import { Operation, type Horizon, type xdr } from '@stellar/stellar-sdk'
import { applySlippage, parseAmount, toDecimalString } from '../money'
import { assertAmount, assemble, toAsset, type BuildContext } from './build'
import {
  assertCanSpend,
  findBalance,
  hasTrustline,
  InsufficientFundsError,
  loadAccount,
  sameAsset,
  type AssetRef,
} from './account'
import { prepareContext, signAndSubmit, type SubmittedTransaction } from './execute'
import { server } from './horizon'
import type { WalletAdapter } from './wallet'

export interface SwapQuote {
  send: AssetRef | null
  receive: AssetRef | null
  sendAmount: string
  expectedReceive: string
  /** The floor to put in the transaction. */
  minimumReceive: string
  /** Intermediate assets when the pair is not direct; empty for a direct pair. */
  path: (AssetRef | null)[]
}

const DEFAULT_SLIPPAGE_BPS = 100

export class SwapError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SwapError'
  }
}

export async function quoteSwap(
  client: Horizon.Server,
  request: { send: AssetRef | null; receive: AssetRef | null; sendAmount: string; slippageBps?: number },
): Promise<SwapQuote> {
  const bps = request.slippageBps ?? DEFAULT_SLIPPAGE_BPS
  const response = await client
    .strictSendPaths(toAsset(request.send), request.sendAmount, [toAsset(request.receive)])
    .call()

  // Compared as stroops: sorting 7-decimal amounts as floats can pick the
  // second-best route when two are a rounding error apart.
  const best = [...response.records].sort(
    (left, right) => compare(parseAmount(right.destination_amount), parseAmount(left.destination_amount)),
  )[0]
  if (best === undefined) {
    throw new SwapError(`no path from ${describe(request.send)} to ${describe(request.receive)}`)
  }

  return {
    send: request.send,
    receive: request.receive,
    sendAmount: request.sendAmount,
    expectedReceive: best.destination_amount,
    // Rounding down can never promise more than the fill.
    minimumReceive: toDecimalString(applySlippage(parseAmount(best.destination_amount), bps)),
    path: (best.path ?? []).map(fromHorizonAsset),
  }
}

export interface SwapInput {
  wallet: WalletAdapter
  source: string
  send: AssetRef | null
  /** `null` is XLM. */
  receive: AssetRef | null
  sendAmount: bigint
  slippageBps?: number
}

export interface SwapResult extends SubmittedTransaction {
  quote: SwapQuote
  /** What the ledger says the path payment delivered, read back from Horizon. */
  sent: bigint
  received: bigint
}

/**
 * The one swap write path: quote, check what the account can actually do, sign,
 * submit, then read the fill back from the ledger.
 *
 * It quotes internally rather than trusting a caller's quote, so the envelope
 * that gets signed is priced at submission time — the floor is what protects
 * the user, not the number on screen.
 */
export async function submitSwap(input: SwapInput): Promise<SwapResult> {
  if (sameAsset(input.send, input.receive)) {
    throw new SwapError('cannot swap an asset for itself')
  }
  assertAmount(input.sendAmount, 'amount')

  // Quote before the local checks: there is no point telling someone to open a
  // trustline for an asset that has no route.
  const quote = await quoteSwap(server(), {
    send: input.send,
    receive: input.receive,
    sendAmount: toDecimalString(input.sendAmount),
    ...(input.slippageBps === undefined ? {} : { slippageBps: input.slippageBps }),
  })

  const [source, context] = await Promise.all([loadAccount(input.source), prepareContext(input.source)])

  if (input.receive !== null && !hasTrustline(source, input.receive)) {
    throw new InsufficientFundsError(
      `this account has no trustline for ${input.receive.code} — add one first, it locks 0.5 XLM`,
    )
  }
  assertCanSpend(source, { asset: input.send, amount: input.sendAmount, fee: context.fee ?? 0n })

  const xdr = buildSwap({ context, destination: input.source, quote })
  const submitted = await signAndSubmit({ xdr, wallet: input.wallet })

  const fill = await readFill(submitted.hash)
  const floor = parseAmount(quote.minimumReceive)
  if (fill === null) {
    // Accepted but unreadable: the money moved, so report it rather than throw.
    return { ...submitted, quote, sent: input.sendAmount, received: findBalance(await loadAccount(input.source), input.receive) - findBalance(source, input.receive) }
  }
  if (fill.received < floor) {
    throw new SwapError(
      `the swap filled at ${toDecimalString(fill.received)}, below the ${quote.minimumReceive} floor (tx ${submitted.hash})`,
    )
  }
  return { ...submitted, quote, sent: fill.sent, received: fill.received }
}

/** Unsigned envelope for a quoted swap. `submitSwap` pins the destination; tests do not. */
export function buildSwap(input: { context: BuildContext; destination: string; quote: SwapQuote }): string {
  return assemble(input.context, [
    Operation.pathPaymentStrictSend({
      sendAsset: toAsset(input.quote.send),
      sendAmount: input.quote.sendAmount,
      destination: input.destination,
      destAsset: toAsset(input.quote.receive),
      destMin: input.quote.minimumReceive,
      path: input.quote.path.map(toAsset),
    }),
  ] as xdr.Operation[])
}

interface PathPaymentRecord {
  type?: string
  source_amount?: string
  amount?: string
}

/** The fill as the ledger recorded it, which excludes the fee a balance delta carries. */
async function readFill(hash: string): Promise<{ sent: bigint; received: bigint } | null> {
  const page = await server().operations().forTransaction(hash).call()
  const record = (page.records as unknown as PathPaymentRecord[]).find(
    (entry) => entry.type === 'path_payment_strict_send' || entry.type === 'path_payment_strict_receive',
  )
  if (record?.amount === undefined) return null
  return {
    sent: parseAmount(record.source_amount ?? '0'),
    received: parseAmount(record.amount),
  }
}

/** `null` is XLM; `CODE:ISSUER` round-trips for everything else. */
export function describe(asset: AssetRef | null): string {
  return asset === null ? 'XLM' : `${asset.code}:${asset.issuer}`
}

function compare(left: bigint, right: bigint): number {
  return left === right ? 0 : left < right ? 1 : -1
}

function fromHorizonAsset(record: { asset_type: string; asset_code?: string; asset_issuer?: string }): AssetRef | null {
  if (record.asset_type === 'native') return null
  return { code: record.asset_code ?? '', issuer: record.asset_issuer ?? '' }
}
