// Proves the swap engine the same way send_smoke proves the send path: the
// same account reads, the same preflight, the same quote, the same builder and
// the same submitter the page will call - with real XLM<->USDC swaps on testnet.
//
// The fill is read back from the ledger, not from what we asked for, so a swap
// that lands under its floor fails this script.
//
// Run: npm run swap:smoke
import { readFileSync } from 'node:fs'
import { Horizon, Keypair } from '@stellar/stellar-sdk'
import { findBalance, loadAccount, type AssetRef } from '../web/src/aevum/stellar/account.ts'
import { listPayments } from '../web/src/aevum/stellar/history.ts'
import { describeHorizonError, prepareContext, signAndSubmit } from '../web/src/aevum/stellar/execute.ts'
import { buildSwap, quoteSwap, submitSwap } from '../web/src/aevum/stellar/swap.ts'
import { KeypairWalletAdapter } from '../web/src/aevum/stellar/wallet.ts'
import { networkConfig } from '../web/src/aevum/network.ts'
import { applySlippage, parseAmount, toDecimalString } from '../web/src/aevum/money.ts'

const PAYER_KEY_PATH = 'secrets/stellar-payer.json'
const FRIENDBOT = 'https://friendbot.stellar.org'
// Verified on mainnet, absent from the testnet book: the honest "no route" case.
const MAINNET_AQUA: AssetRef = {
  code: 'AQUA',
  issuer: 'GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA',
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function pass(label: string, detail: unknown): void {
  console.log(`PASS ${label}\n     ${JSON.stringify(detail)}`)
}

async function expectFailure(label: string, run: () => Promise<unknown>, matches: RegExp): Promise<void> {
  try {
    await run()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    assert(matches.test(message), `${label}: wrong error - ${message}`)
    pass(label, { error: message })
    return
  }
  throw new Error(`${label}: expected a failure, got none`)
}

const net = networkConfig()
const server = new Horizon.Server('https://horizon-testnet.stellar.org')
const payer = JSON.parse(readFileSync(PAYER_KEY_PATH, 'utf8')) as { publicKey: string; secret: string }
const wallet = new KeypairWalletAdapter(payer.secret, net.networkPassphrase)
const { address } = await wallet.connect()
assert(address === payer.publicKey, 'the adapter must sign for the payer')
const usdc: AssetRef = { code: net.usdc.code, issuer: net.usdc.issuer }

const start = await loadAccount(address)
console.log(
  `payer ${address.slice(0, 6)}... holds ${toDecimalString(findBalance(start, null))} XLM and ${toDecimalString(findBalance(start, usdc))} USDC`,
)

// 1. The floor is the quote rounded down, exactly as the DEX accepts it.
const q1 = await quoteSwap(server, { send: null, receive: usdc, sendAmount: '10' })
const expectedFloor = toDecimalString(applySlippage(parseAmount(q1.expectedReceive), 100))
assert(
  q1.minimumReceive === expectedFloor,
  `floor ${q1.minimumReceive} is not 1% under ${q1.expectedReceive}, rounded down`,
)
pass('the quote floors 1% under the expected fill, rounded down', {
  expected: q1.expectedReceive,
  floor: q1.minimumReceive,
  hops: q1.path.length,
})

// 2. XLM -> USDC, through the engine.
const beforeBuy = await loadAccount(address)
const buy = await submitSwap({ wallet, source: address, send: null, receive: usdc, sendAmount: parseAmount('10') })
const afterBuy = await loadAccount(address)
const usdcDelta = findBalance(afterBuy, usdc) - findBalance(beforeBuy, usdc)
const xlmDelta = findBalance(afterBuy, null) - findBalance(beforeBuy, null)
assert(buy.received >= parseAmount(buy.quote.minimumReceive), 'the fill landed under its floor')
assert(usdcDelta === buy.received, `USDC delta ${usdcDelta} does not match the ledger fill ${buy.received}`)
assert(buy.sent === parseAmount('10'), 'the ledger says a different amount was sent')
// The fee is paid in XLM as well, so the balance falls by the amount plus the fee.
assert(
  xlmDelta <= -parseAmount('10') && xlmDelta > -(parseAmount('10') + parseAmount('0.1')),
  `XLM delta ${toDecimalString(xlmDelta)} is not the amount plus a fee`,
)
pass('10 XLM bought USDC on the testnet book', {
  hash: buy.hash,
  ledger: buy.ledger,
  sent: toDecimalString(buy.sent),
  received: toDecimalString(buy.received),
  floor: buy.quote.minimumReceive,
})

// 3. USDC -> XLM, the other direction on the same book.
const beforeSell = await loadAccount(address)
const sell = await submitSwap({ wallet, source: address, send: usdc, receive: null, sendAmount: parseAmount('5') })
const afterSell = await loadAccount(address)
const usdcOut = findBalance(beforeSell, usdc) - findBalance(afterSell, usdc)
assert(usdcOut === parseAmount('5'), `USDC spent ${usdcOut} is not 5`)
assert(sell.received >= parseAmount(sell.quote.minimumReceive), 'the sell landed under its floor')
pass('5 USDC bought XLM on the same book', {
  hash: sell.hash,
  ledger: sell.ledger,
  sent: toDecimalString(sell.sent),
  received: toDecimalString(sell.received),
  floor: sell.quote.minimumReceive,
})

// 4. The activity feed has to read that transaction as a swap, not as a payment
//    to itself: it carries two assets, and neither amount describes it alone.
const feed = await listPayments(address, { limit: 10 })
const recorded = feed.entries.find((entry) => entry.txHash === buy.hash)
assert(recorded !== undefined, 'the swap is missing from the payment history')
assert(recorded.swap, 'the history did not classify the swap as a swap')
assert(recorded.path !== null, 'the history kept no legs for the swap')
const sentLeg = recorded.path.sent
const receivedLeg = recorded.path.received
assert(sentLeg.asset === null, 'the sent leg should be XLM')
assert(sentLeg.amount === parseAmount('10'), 'the sent leg is not 10 XLM')
assert(receivedLeg.amount === buy.received, 'the received leg is not what the ledger says arrived')
assert(receivedLeg.asset?.code === 'USDC', 'the received leg should be USDC')
pass('the activity feed reports the swap with both legs', {
  kind: recorded.kind,
  sent: `${toDecimalString(sentLeg.amount)} ${sentLeg.asset?.code ?? 'XLM'}`,
  received: `${toDecimalString(receivedLeg.amount)} ${receivedLeg.asset?.code ?? 'XLM'}`,
})

// 5. No route is a normal answer, not a crash: nothing here quotes AQUA.
await expectFailure(
  'an asset with no market reports no path',
  () => submitSwap({ wallet, source: address, send: null, receive: MAINNET_AQUA, sendAmount: parseAmount('1') }),
  /no path/,
)

// 6. The trustline is checked before the wallet is asked to sign anything.
const fresh = Keypair.random()
await fetch(`${FRIENDBOT}?addr=${fresh.publicKey()}`)
await loadAccount(fresh.publicKey())
await expectFailure(
  'a missing receive trustline stops before the signature',
  () =>
    submitSwap({
      wallet: new KeypairWalletAdapter(fresh.secret(), net.networkPassphrase),
      source: fresh.publicKey(),
      send: null,
      receive: usdc,
      sendAmount: parseAmount('1'),
    }),
  /no trustline for USDC/,
)

// 7. A floor above the market is rejected, and the error says what to do.
const q6 = await quoteSwap(server, { send: null, receive: usdc, sendAmount: '5' })
const impossible = { ...q6, minimumReceive: toDecimalString(parseAmount(q6.expectedReceive) * 2n) }
const context = await prepareContext(address)
let rejected = false
try {
  await signAndSubmit({ xdr: buildSwap({ context, destination: address, quote: impossible }), wallet })
} catch (error) {
  rejected = true
  const message = describeHorizonError(error)
  assert(message === 'the price moved past your minimum \u2014 quote again', `unexpected message: ${message}`)
  pass('a floor above the market fails with op_under_dest_min', { message })
}
assert(rejected, 'a floor above the market was accepted')

// 8. Swapping an asset for itself is a caller bug, caught before the network.
await expectFailure(
  'swapping XLM for XLM is refused locally',
  () => submitSwap({ wallet, source: address, send: null, receive: null, sendAmount: parseAmount('1') }),
  /cannot swap an asset for itself/,
)

const end = await loadAccount(address)
console.log(
  `\nall eight checks passed - XLM ${toDecimalString(findBalance(end, null))}, USDC ${toDecimalString(findBalance(end, usdc))}`,
)
