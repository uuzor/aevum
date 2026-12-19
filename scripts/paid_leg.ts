// Proves the paid leg: a real USDC payment on testnet, signed by the payer,
// submitted to Horizon, and then observed to move an order out of awaiting
// deposit.
//
// Everything a client would do goes through the HTTP routes. The two exceptions
// are deliberate and named where they happen: KYC is submitted through the
// vendor client because the hosted flow is a browser redirect, and the payment
// is signed here because this script holds the key a wallet would hold.
//
// Run: node scripts/paid_leg.ts [--amount 1500]
import { readFileSync } from 'node:fs'
import { Horizon, Keypair, Networks, TransactionBuilder } from '@stellar/stellar-sdk'
import { createAuthService, loadAuthConfig, signMessage } from '../src/auth/index.ts'
import { connect } from '../src/db/index.ts'
import { createIntegrations } from '../src/integrations/index.ts'
import { buildApp } from '../src/http/app.ts'
import { createProfileService } from '../src/profiles/service.ts'
import { createRampService, loadRampConfig } from '../src/ramp/index.ts'
import { createWalletService } from '../src/wallets/service.ts'

const PH_BANK_CODE = '010530000'
const PH_ACCOUNT = '1234567890'
const HORIZON = 'https://horizon-testnet.stellar.org'
const KYC_DEADLINE_MS = 90_000
const STATUS_DEADLINE_MS = 300_000
const POLL_INTERVAL_MS = 5_000

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function step(name: string, detail?: unknown): void {
  console.log(`\n== ${name}`)
  if (detail !== undefined) console.log(`   ${JSON.stringify(detail)}`)
}

const amountIndex = process.argv.indexOf('--amount')
const fiatAmount = amountIndex === -1 ? 1_500 : Number(process.argv[amountIndex + 1])
assert(Number.isFinite(fiatAmount) && fiatAmount > 0, '--amount wants a positive number')

const payer = Keypair.fromSecret(
  (JSON.parse(readFileSync('secrets/stellar-payer.json', 'utf8')) as { secret: string }).secret,
)
const server = new Horizon.Server(HORIZON)

const db = connect()
const auth = createAuthService({ db, config: loadAuthConfig() })
const integrations = createIntegrations()
const app = buildApp({
  db,
  auth,
  profiles: createProfileService({ db }),
  ramp: createRampService({
    db,
    auth,
    gaian: integrations.gaian,
    kycCallbackUrl: loadRampConfig().kycCallbackUrl,
  }),
  wallets: createWalletService({ db, fystack: integrations.fystack }),
  http: { corsOrigins: [], trustProxy: 'loopback' },
})

interface Response {
  status: number
  body: Record<string, unknown> | null
}

async function call(
  method: string,
  url: string,
  options: { payload?: unknown; token?: string; key?: string } = {},
): Promise<Response> {
  const headers: Record<string, string> = {}
  if (options.token !== undefined) headers.authorization = `Bearer ${options.token}`
  if (options.key !== undefined) headers['idempotency-key'] = options.key
  const response = await app.inject({
    method: method as 'GET',
    url,
    headers,
    ...(options.payload === undefined ? {} : { payload: options.payload as object }),
  })
  return {
    status: response.statusCode,
    body: response.statusCode === 204 ? null : (response.json() as Record<string, unknown>),
  }
}

async function usdcBalance(address: string): Promise<string> {
  const account = await server.loadAccount(address)
  const line = account.balances.find(
    (entry) => 'asset_code' in entry && entry.asset_code === 'USDC',
  )
  return line?.balance ?? '0'
}

async function main(): Promise<void> {
  const address = payer.publicKey()
  step('payer', { address, usdc: await usdcBalance(address) })

  const nonce = await call('POST', '/auth/nonce', { payload: { address } })
  assert(nonce.status === 200, `nonce failed: ${nonce.status}`)
  const challenge = nonce.body as { nonce: string; message: string }
  const verified = await call('POST', '/auth/verify', {
    payload: { address, nonce: challenge.nonce, signature: signMessage(payer, challenge.message) },
  })
  assert(verified.status === 200, `sign-in failed: ${verified.status} ${JSON.stringify(verified.body)}`)
  const token = (verified.body as { token: string }).token
  step('signed in with proof of control', { address })

  const created = await call('POST', '/ramp/users', { token })
  assert(created.status === 201 || created.status === 200, `ramp user failed: ${created.status}`)
  const user = created.body?.user as { id: string; gaianUserId: string }
  step('ramp user', { id: user.id, gaianUserId: user.gaianUserId })

  // Sandbox only: production KYC is the hosted redirect from POST /ramp/users/:id/kyc-link.
  const tag = Date.now().toString(36)
  await integrations.gaian.submitKyc({
    userId: user.gaianUserId,
    firstName: 'Paid',
    lastName: 'Leg',
    email: `paid_leg_${tag}@aether.test`,
    gender: 'male',
    dateOfBirth: '1990-01-15',
    nationality: 'PH',
    nationalId: `P${tag}`,
    type: 'PASSPORT',
    expiryDate: '2032-01-01',
    addressLine1: '1 Ayala Avenue',
    city: 'Makati',
    countryOfResidence: 'PH',
    occupation: 'OCC9',
    phoneCountryCode: '+63',
    phoneNumber: '9171234567',
  })

  let kycStatus = 'NOT_STARTED'
  const kycDeadline = Date.now() + KYC_DEADLINE_MS
  while (Date.now() < kycDeadline) {
    const read = await call('GET', `/ramp/users/${user.id}`, { token })
    kycStatus = String((read.body?.user as { kycStatus: string }).kycStatus)
    if (kycStatus === 'APPROVED' || kycStatus === 'REJECTED') break
    await new Promise((resolve) => setTimeout(resolve, 2_000))
  }
  assert(kycStatus === 'APPROVED', `KYC never approved: ${kycStatus}`)
  step('KYC approved')

  const quote = await call('POST', '/ramp/sell/quote', {
    token,
    payload: { country: 'PH', accountNumber: PH_ACCOUNT, bankCode: PH_BANK_CODE, amount: fiatAmount },
  })
  assert(quote.status === 200, `quote failed: ${quote.status} ${JSON.stringify(quote.body)}`)
  const quoted = quote.body as Record<string, unknown>
  step('sell quote', {
    fiat: `${String(quoted.fiatAmount)} ${String(quoted.fiatCurrency)}`,
    settlement: `${String(quoted.settlementAmount)} ${String(quoted.settlementCurrency)}`,
    rate: quoted.exchangeRate,
  })

  const held = Number(await usdcBalance(address))
  const owed = Number(quoted.settlementAmount)
  assert(
    held >= owed,
    `payer holds ${held} USDC but the quote needs ${owed}; buy more with npm run stellar:payer -- --buy N`,
  )

  const placed = await call('POST', '/ramp/orders', {
    token,
    payload: { quoteId: String(quoted.quoteId) },
    key: `paid-leg-${tag}`,
  })
  assert(placed.status === 201, `order failed: ${placed.status} ${JSON.stringify(placed.body)}`)
  const order = placed.body?.order as Record<string, unknown>
  const orderId = String(order.id)
  step('order placed', {
    id: orderId,
    status: order.status,
    statusLabel: order.statusLabel,
    depositAddress: order.depositAddress,
    memo: order.memo,
  })

  const unsigned = TransactionBuilder.fromXDR(String(order.encodedTransaction), Networks.TESTNET)
  assert(!('innerTransaction' in unsigned), 'the vendor returned a fee-bump envelope')

  const payment = unsigned.operations[0]
  step('envelope before signing', {
    operation: payment?.type,
    destination: payment !== undefined && 'destination' in payment ? payment.destination : undefined,
    amount: payment !== undefined && 'amount' in payment ? payment.amount : undefined,
  })

  unsigned.sign(payer)
  const submitted = await server.submitTransaction(unsigned)
  step('submitted to Horizon', {
    hash: submitted.hash,
    ledger: submitted.ledger,
    successful: submitted.successful,
  })

  const checked = await call('POST', `/ramp/orders/${orderId}/verify`, {
    token,
    payload: { txHash: submitted.hash },
  })
  assert(checked.status === 200, `verify failed: ${checked.status} ${JSON.stringify(checked.body)}`)
  const verification = checked.body as Record<string, unknown>
  step('vendor verified the hash', {
    verified: verification.verified,
    statusLabel: verification.statusLabel,
    message: verification.message,
  })
  assert(verification.verified === true, `the vendor did not verify the payment: ${String(verification.message)}`)

  const seen: string[] = []
  let final = verification.order as Record<string, unknown>
  const statusDeadline = Date.now() + STATUS_DEADLINE_MS
  while (Date.now() < statusDeadline) {
    const read = await call('GET', `/ramp/orders/${orderId}`, { token })
    assert(read.status === 200, `order read failed: ${read.status}`)
    final = read.body?.order as Record<string, unknown>
    const label = `${String(final.status)} ${String(final.statusLabel)}`
    if (seen[seen.length - 1] !== label) {
      seen.push(label)
      console.log(`   ${new Date().toISOString()}  ${label}  terminal=${String(final.terminal)}`)
    }
    if (final.terminal === true) break
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
  }

  step('final', {
    orderId,
    txHash: final.txHash,
    status: final.status,
    statusLabel: final.statusLabel,
    terminal: final.terminal,
    statusesSeen: seen,
  })

  const explorer = `https://stellar.expert/explorer/testnet/tx/${submitted.hash}`
  console.log(`\n${explorer}\n`)

  assert(final.terminal === true, `order never reached a terminal status; saw ${seen.join(' -> ')}`)
  assert(final.txHash === submitted.hash, 'the order did not record the hash we submitted')
  console.log('PAID LEG PROVEN: payment submitted, verified by the vendor, order terminal.')
}

await main()
