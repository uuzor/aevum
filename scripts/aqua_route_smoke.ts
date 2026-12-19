// Proves the fee-bearing swap route with the same modules the swap screen calls:
// `quoteRoute` picks between the SDEX path payment and the Aquarius collector
// route, and `submitAquariusSwap` executes the collector leg so the fee lands in
// the collector's own balance.
//
// Testnet prices disagree between venues, so this does not require Aquarius to
// win: it checks that the choice is the better of the two quotes, then executes
// the Aquarius leg regardless, which is the one that earns.
//
// Run: npm run aqua:smoke
import { readFileSync } from 'node:fs'
import { AquariusClient, Asset } from '@aquariusdefi/sdk'
import { env } from '../web/src/aevum/env.ts'
import { parseAmount, toDecimalString } from '../web/src/aevum/money.ts'
import { networkConfig } from '../web/src/aevum/network.ts'
import type { AssetRef } from '../web/src/aevum/stellar/account.ts'
import { quoteAquarius, submitAquariusSwap } from '../web/src/aevum/stellar/aquarius.ts'
import { server } from '../web/src/aevum/stellar/horizon.ts'
import { quoteRoute } from '../web/src/aevum/stellar/route.ts'
import { quoteSwap } from '../web/src/aevum/stellar/swap.ts'
import { KeypairWalletAdapter } from '../web/src/aevum/stellar/wallet.ts'

const payer = JSON.parse(readFileSync('secrets/stellar-payer.json', 'utf8')) as { secret: string }
const net = networkConfig()
const usdc: AssetRef = { code: net.usdc.code, issuer: net.usdc.issuer }
const collectorId = process.env.NEXT_PUBLIC_AQUA_FEE_COLLECTOR?.trim()
if (collectorId === undefined || collectorId === '') throw new Error('set NEXT_PUBLIC_AQUA_FEE_COLLECTOR')

const collector = new AquariusClient({ network: net.key }).feeCollector(collectorId)
const sdkUsdc = Asset.classic(usdc.code, usdc.issuer)
const before = await collector.balance(sdkUsdc)

const amount = parseAmount('5')
const request = { send: null, receive: usdc, sendAmount: amount, slippageBps: 200 }

const [aqua, sdex] = await Promise.all([quoteAquarius(request), quoteSwap(server(), {
  send: null,
  receive: usdc,
  sendAmount: toDecimalString(amount),
  slippageBps: 200,
})])
if (aqua === null) throw new Error('Aquarius quoted nothing for XLM -> USDC')
console.log(`aquarius out=${toDecimalString(aqua.amountOut)} fee=${toDecimalString(aqua.feeAmount)}`)
console.log(`sdex     out=${sdex.expectedReceive}`)

const chosen = await quoteRoute(request)
const better = aqua.amountOut >= parseAmount(sdex.expectedReceive) ? 'aquarius' : 'sdex'
// NEXT_PUBLIC_SWAP_ENGINE can pin an engine for a demo; the choice must then follow the pin.
const expected = env.swapEngine === 'best' ? better : env.swapEngine
if (chosen.engine !== expected) throw new Error(`route picked ${chosen.engine}, expected ${expected} (preference ${env.swapEngine})`)
console.log(`chosen   ${chosen.engine} out=${chosen.expectedReceive} fee=${chosen.fee} (${chosen.feeBps}bps)`)

const wallet = new KeypairWalletAdapter(payer.secret, net.networkPassphrase)
const { address } = await wallet.connect()
const result = await submitAquariusSwap({ wallet, source: address, ...request })
console.log(`filled   ${toDecimalString(result.received)} ${usdc.code} for ${toDecimalString(result.sent)} XLM, ledger ${result.ledger}`)
console.log(`tx       ${result.hash}`)
if (result.received < parseAmount(result.quote.minimumReceive)) throw new Error('fill landed below the floor')

const gained = (await collector.balance(sdkUsdc)) - before
console.log(`fee      collector gained ${gained.toString()} raw ${usdc.code}`)
if (gained <= 0n) throw new Error('the collector recorded no fee, so the swap did not route through it')
console.log('PASS')
