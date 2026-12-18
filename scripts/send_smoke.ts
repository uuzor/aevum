// Proves the send screen's path: the same account reads, the same preflight,
// the same builder and the same submitter the page calls — with a real USDC
// payment on testnet, signed by the payer key the scripts already hold.
//
// The recipient is created here so the run is self-contained: friendbot funds
// it, a USDC trustline opens it, then the payment must land to the stroop.
//
// Run: node --env-file=web/.env.local scripts/send_smoke.ts [--amount 1.5]
import { readFileSync } from 'node:fs'
import { Asset, Horizon, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk'
import { assertCanSpend, assertDestinationCanReceive, loadAccount } from '../web/src/aevum/stellar/account.ts'
import { prepareContext, signAndSubmit } from '../web/src/aevum/stellar/execute.ts'
import { buildPayment } from '../web/src/aevum/stellar/payments.ts'
import { submitTransfer } from '../web/src/aevum/stellar/transfer.ts'
import { KeypairWalletAdapter } from '../web/src/aevum/stellar/wallet.ts'
import { networkConfig } from '../web/src/aevum/network.ts'
import { DECIMALS, parseAmount } from '../web/src/aevum/money.ts'

const PAYER_KEY_PATH = 'secrets/stellar-payer.json'
const HORIZON = 'https://horizon-testnet.stellar.org'
const FRIENDBOT = 'https://friendbot.stellar.org'

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function pass(label: string, detail: unknown): void {
  console.log(`PASS ${label}\n     ${JSON.stringify(detail)}`)
}

const amountArg = process.argv.indexOf('--amount')
const amount = parseAmount(amountArg === -1 ? '1.5' : (process.argv[amountArg + 1] ?? '1.5'))

const usdc = new Asset(networkConfig().usdc.code, networkConfig().usdc.issuer)
const server = new Horizon.Server(HORIZON)

const payer = JSON.parse(readFileSync(PAYER_KEY_PATH, 'utf8')) as { publicKey: string; secret: string }
const wallet = new KeypairWalletAdapter(payer.secret, networkConfig().networkPassphrase)
const { address } = await wallet.connect()
assert(address === payer.publicKey, 'the adapter must sign for the payer')

// A fresh recipient per run: nothing is reused, so a repeat cannot pass on a stale balance.
const recipientKeypair = Keypair.random()
const recipient = recipientKeypair.publicKey()
await fetch(`${FRIENDBOT}?addr=${recipient}`)
const funding = await server.loadAccount(recipient)
const trust = new TransactionBuilder(funding, { fee: '10000', networkPassphrase: Networks.TESTNET })
  .addOperation(Operation.changeTrust({ asset: usdc }))
  .setTimeout(60)
  .build()
trust.sign(recipientKeypair)
await server.submitTransaction(trust)
pass('a fresh recipient holds USDC at zero', { recipient })

const before = await loadAccount(recipient)
const source = await loadAccount(address)
assertDestinationCanReceive(before, { code: usdc.getCode(), issuer: usdc.getIssuer() })
pass('the preflight the page runs accepts the destination', { exists: before.exists, subentries: before.subentryCount })

const context = await prepareContext(address)
assertCanSpend(source, { asset: { code: usdc.getCode(), issuer: usdc.getIssuer() }, amount, fee: context.fee ?? 0n })
pass('the preflight accepts the amount against the real balance', {
  fee: context.fee?.toString(),
  balance: source.balances.find((entry) => entry.asset?.code === usdc.getCode())?.balance.toString(),
})

const xdr = buildPayment({
  ...context,
  destination: recipient,
  asset: { code: usdc.getCode(), issuer: usdc.getIssuer() },
  amount,
})
const submitted = await signAndSubmit({ xdr, wallet })
pass('the payment is submitted and included in a ledger', submitted)

const after = await loadAccount(recipient)
const landed = after.balances.find(
  (entry) => entry.asset?.code === usdc.getCode() && entry.asset.issuer === usdc.getIssuer(),
)?.balance
assert(landed !== undefined, 'the recipient has no USDC balance row')
assert(
  landed === amount,
  `the recipient should hold exactly ${amount} stroops, holds ${landed.toString()}`,
)
pass('the recipient holds exactly the amount sent', {
  amount: Number(landed) / 10 ** DECIMALS,
  code: usdc.getCode(),
  ledger: submitted.ledger,
})

// An address that is not on the ledger yet cannot be paid: it has to be created,
// and only XLM can do that. This drives the same `submitTransfer` the page calls.
const newborn = Keypair.random().publicKey()
const absent = await loadAccount(newborn)
assert(!absent.exists, 'a fresh keypair must not be on the ledger already')
pass('a fresh address is not on the ledger', { address: newborn })

const opening = parseAmount('2')
const created = await submitTransfer({
  from: address,
  wallet,
  destination: newborn,
  asset: null,
  amount: opening,
})
assert(created.createdAccount, 'a transfer to an unopened address must create it, not pay it')
pass('the transfer created the account', { hash: created.hash, ledger: created.ledger })

const opened = await loadAccount(newborn)
assert(opened.exists, 'the created account must exist now')
const held = opened.balances.find((entry) => entry.asset === null)?.balance
assert(
  held === opening,
  `the new account should hold exactly ${opening} stroops, holds ${held?.toString() ?? 'nothing'}`,
)
pass('the new account holds exactly its opening balance', {
  balance: Number(held) / 10 ** DECIMALS,
  address: newborn,
})

const never = Keypair.random().publicKey()
let refused = ''
try {
  await submitTransfer({
    from: address,
    wallet,
    destination: never,
    asset: { code: usdc.getCode(), issuer: usdc.getIssuer() },
    amount: parseAmount('1'),
  })
} catch (error) {
  refused = (error as Error).message
}
assert(refused.includes('send it XLM first'), `a token to an unopened address should be refused, got ${refused}`)
pass('a token transfer to an unopened address is refused before it is signed', { message: refused })

console.log('\nall checks passed')
