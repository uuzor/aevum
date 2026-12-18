/**
 * The Stellar DEX, read and written.
 *
 * Reading the book tells you what the market looks like; offers are the user's
 * own resting orders. A filled swap (path payment) and a resting offer are
 * different products on the same book — the first takes liquidity, the second
 * provides it.
 */
import { Operation, type xdr } from '@stellar/stellar-sdk'
import { parseAmount, toDecimalString } from '../money'
import type { AssetRef } from './account'
import { assemble, toAsset, type BuildContext } from './build'
import { server } from './horizon'

export interface BookLevel {
  /** Counter units per base unit. */
  price: number
  amount: bigint
}

export interface OrderBookView {
  base: AssetRef | null
  counter: AssetRef | null
  bids: BookLevel[]
  asks: BookLevel[]
  /** Best ask minus best bid, in counter units. `null` when one side is empty. */
  spread: number | null
}

interface HorizonPriceLevel {
  price: string
  amount: string
}

export async function getOrderBook(
  base: AssetRef | null,
  counter: AssetRef | null,
  limit = 20,
): Promise<OrderBookView> {
  const book = await server().orderbook(toAsset(base), toAsset(counter)).limit(limit).call()

  const bids = (book.bids as unknown as HorizonPriceLevel[]).map(normalizeLevel)
  const asks = (book.asks as unknown as HorizonPriceLevel[]).map(normalizeLevel)

  const bestBid = bids[0]?.price
  const bestAsk = asks[0]?.price

  return {
    base,
    counter,
    bids,
    asks,
    spread: bestBid === undefined || bestAsk === undefined ? null : bestAsk - bestBid,
  }
}

function normalizeLevel(level: HorizonPriceLevel): BookLevel {
  return { price: Number(level.price), amount: parseAmount(level.amount) }
}

export interface OfferView {
  id: string
  selling: AssetRef | null
  buying: AssetRef | null
  /** In units of `selling`, in stroops. */
  amount: bigint
  price: string
}

interface HorizonOffer {
  id: string | number
  selling: { asset_type: string; asset_code?: string; asset_issuer?: string }
  buying: { asset_type: string; asset_code?: string; asset_issuer?: string }
  amount: string
  price: string
}

export async function listOffers(address: string): Promise<OfferView[]> {
  const page = await server().offers().forAccount(address).call()
  const records = page.records as unknown as HorizonOffer[]

  return records.map((offer) => ({
    id: String(offer.id),
    selling: assetRef(offer.selling),
    buying: assetRef(offer.buying),
    amount: parseAmount(offer.amount),
    price: offer.price,
  }))
}

function assetRef(asset: { asset_type: string; asset_code?: string; asset_issuer?: string }): AssetRef | null {
  return asset.asset_type === 'native' ? null : { code: asset.asset_code ?? '', issuer: asset.asset_issuer ?? '' }
}

/**
 * Resting order to sell `amount` of `selling`. `price` is counter-per-base as a
 * decimal string, exactly as it is displayed — the protocol wants a rational,
 * and passing a float here is how prices drift.
 */
export function buildManageSellOffer(
  input: BuildContext & {
    selling: AssetRef | null
    buying: AssetRef | null
    amount: bigint
    price: string
    offerId?: string
  },
): string {
  return assemble(input, [
    Operation.manageSellOffer({
      selling: toAsset(input.selling),
      buying: toAsset(input.buying),
      amount: input.amount === 0n ? '0' : toDecimalString(input.amount),
      price: input.price,
      ...(input.offerId === undefined ? {} : { offerId: input.offerId }),
    }),
  ] as xdr.Operation[])
}

/** Resting order to buy `amount` of `buying`, paying with `selling`. */
export function buildManageBuyOffer(
  input: BuildContext & {
    selling: AssetRef | null
    buying: AssetRef | null
    amount: bigint
    price: string
    offerId?: string
  },
): string {
  return assemble(input, [
    Operation.manageBuyOffer({
      selling: toAsset(input.selling),
      buying: toAsset(input.buying),
      buyAmount: toDecimalString(input.amount),
      price: input.price,
      ...(input.offerId === undefined ? {} : { offerId: input.offerId }),
    }),
  ] as xdr.Operation[])
}

/** Cancelling is a sell offer for zero: the protocol's own idiom for it. */
export function buildCancelOffer(
  input: BuildContext & { selling: AssetRef | null; buying: AssetRef | null; offerId: string },
): string {
  return assemble(input, [
    Operation.manageSellOffer({
      selling: toAsset(input.selling),
      buying: toAsset(input.buying),
      amount: '0',
      price: '1',
      offerId: input.offerId,
    }),
  ] as xdr.Operation[])
}

