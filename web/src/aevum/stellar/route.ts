/**
 * One swap screen, two engines, and the better price wins.
 *
 * `sdex` is the path payment the app has always used: no fee hook, so it earns
 * nothing. `aquarius` routes through the AMMs and our provider-fee collector,
 * which keeps a basis-point cut of the output. Both are quoted for the same
 * amount and the larger net output is the one the screen shows.
 *
 * The comparison is net-to-net on purpose: the Aquarius quote is already what
 * the account receives after our fee, so a fee-bearing route that still pays
 * more is a better deal for the user, not a worse one.
 */
import { env } from '../env'
import { parseAmount, toDecimalString } from '../money'
import type { AssetRef } from './account'
import { aquaConfigured, aquaFeeBps, quoteAquarius, submitAquariusSwap } from './aquarius'
import { server } from './horizon'
import { quoteSwap, submitSwap, SwapError, type SwapQuote, type SwapResult } from './swap'
import type { WalletAdapter } from './wallet'

export type SwapEngine = 'sdex' | 'aquarius'

export interface RouteQuote extends SwapQuote {
  engine: SwapEngine
  /** What our fee takes, in receive units. Zero on the SDEX leg, which cannot charge one. */
  fee: string
  /** Basis points charged on this route, for the label. */
  feeBps: number
}

export async function quoteRoute(input: {
  send: AssetRef | null
  receive: AssetRef | null
  sendAmount: bigint
  slippageBps: number
}): Promise<RouteQuote> {
  const [sdex, aqua] = await Promise.all([
    quoteSwap(server(), {
      send: input.send,
      receive: input.receive,
      sendAmount: toDecimalString(input.sendAmount),
      slippageBps: input.slippageBps,
    }).catch(() => null),
    aquaConfigured() ? quoteAquarius(input) : Promise.resolve(null),
  ])

  const viaAquarius: RouteQuote | null =
    aqua === null
      ? null
      : {
          send: input.send,
          receive: input.receive,
          sendAmount: toDecimalString(aqua.amountIn),
          expectedReceive: toDecimalString(aqua.amountOut),
          minimumReceive: toDecimalString(aqua.minimumOut),
          path: [],
          engine: 'aquarius',
          fee: toDecimalString(aqua.feeAmount),
          feeBps: aquaFeeBps(),
        }

  if (viaAquarius !== null && sdex !== null) {
    if (env.swapEngine === 'aquarius') return viaAquarius
    if (env.swapEngine === 'sdex') return { ...sdex, engine: 'sdex', fee: '0', feeBps: 0 }
    // Compared in stroops: two quotes a stroop apart must not flip the route.
    return aqua !== null && aqua.amountOut >= parseAmount(sdex.expectedReceive)
      ? viaAquarius
      : { ...sdex, engine: 'sdex', fee: '0', feeBps: 0 }
  }
  if (viaAquarius !== null) return viaAquarius
  if (sdex !== null) return { ...sdex, engine: 'sdex', fee: '0', feeBps: 0 }
  throw new SwapError('no route on the SDEX or on Aquarius for this pair')
}

export async function submitRoute(input: {
  wallet: WalletAdapter
  source: string
  send: AssetRef | null
  receive: AssetRef | null
  sendAmount: bigint
  slippageBps: number
  engine: SwapEngine
}): Promise<SwapResult> {
  if (input.engine === 'aquarius') {
    return submitAquariusSwap({
      wallet: input.wallet,
      source: input.source,
      send: input.send,
      receive: input.receive,
      sendAmount: input.sendAmount,
      slippageBps: input.slippageBps,
    })
  }
  return submitSwap(input)
}
