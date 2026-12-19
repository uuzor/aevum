// Live off-ramp checks: real routes, real sessions, real Gaian sandbox.
// Run: node --env-file=.env scripts/offramp_smoke.ts
//
// The corridor under test is the Philippines. Gaian refuses payouts in VN for a
// PH identity and in VN for a VN identity, so PH is the one corridor where a
// quote, an order and a signable XDR were observed end to end.
//
// Two vendor facts shape what can be asserted here:
//   - `listBanks` answers 502 in sandbox, so the bank list is checked as a
//     mapped failure rather than as data.
//   - `verifyAccount` does not really validate in sandbox: a nonexistent
//     account comes back `valid: true` with a canned name. The check below pins
//     the pass-through shape, not the vendor's opinion of the account.
import { Keypair } from '@stellar/stellar-sdk'
import { createAuthService, loadAuthConfig, signMessage } from '../src/auth/index.ts'
import { connect } from '../src/db/index.ts'
import { decodeDepositTransaction } from '../src/integrations/gaian.ts'
import { createIntegrations } from '../src/integrations/index.ts'
import { buildApp } from '../src/http/app.ts'
import { createProfileService } from '../src/profiles/service.ts'
import { createRampService, loadRampConfig } from '../src/ramp/index.ts'
import { createWalletService } from '../src/wallets/service.ts'

/** A Philippine bank BIN and account the sandbox accepts for a payout quote. */
const PH_BANK_CODE = '010530000'
const PH_ACCOUNT = '1234567890'
/** Every read route masks the number; the last four are the account's name. */
const PH_MASKED = '•••• 7890'

const HORIZON = 'https://horizon-testnet.stellar.org'
const KYC_DEADLINE_MS = 60_000
const POLL_INTERVAL_MS = 2_000

let failures = 0

function pass(name: string, detail?: unknown): void {
  console.log(`PASS ${name}`)
  if (detail !== undefined) console.log(`     ${JSON.stringify(detail)}`)
}

function fail(name: string, message: string): void {
  failures += 1
  console.log(`FAIL ${name}`)
  console.log(`     ${message}`)
}

async function check(name: string, fn: () => unknown): Promise<void> {
  try {
    pass(name, await fn())
  } catch (error) {
    fail(name, error instanceof Error ? error.message : String(error))
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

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

function errorCode(body: Record<string, unknown> | null): unknown {
  const error = body?.error
  return typeof error === 'object' && error !== null ? (error as Record<string, unknown>).code : undefined
}

async function signIn(keypair: Keypair): Promise<{ token: string; address: string }> {
  const address = keypair.publicKey()
  const nonce = await call('POST', '/auth/nonce', { payload: { address } })
  assert(nonce.status === 200, `nonce failed: ${nonce.status}`)
  const challenge = nonce.body as { nonce: string; message: string }
  const verified = await call('POST', '/auth/verify', {
    payload: { address, nonce: challenge.nonce, signature: signMessage(keypair, challenge.message) },
  })
  assert(verified.status === 200, `verify failed: ${verified.status} ${JSON.stringify(verified.body)}`)
  return { token: (verified.body as { token: string }).token, address }
}

const payer = await signIn(Keypair.random())
const other = await signIn(Keypair.random())

// A payout quote is built from the payer's own sequence number, so the account
// has to exist on-chain before an order can be placed.
const funded = await fetch(`${HORIZON.replace('horizon-testnet', 'friendbot')}?addr=${payer.address}`)
assert(funded.ok, `friendbot gave ${funded.status}`)

const created = await call('POST', '/ramp/users', { token: payer.token })
assert(created.status === 201, `ramp user creation failed: ${created.status}`)
const rampUserId = (created.body?.user as { id: string }).id

const tag = Date.now().toString(36)
await integrations.gaian.submitKyc({
  userId: (created.body?.user as { gaianUserId: string }).gaianUserId,
  firstName: 'Off',
  lastName: 'Ramp',
  email: `offramp_${tag}@aether.test`,
  gender: 'male',
  dateOfBirth: '1990-01-15',
  nationality: 'PH',
  nationalId: `O${tag}`,
  type: 'PASSPORT',
  expiryDate: '2032-01-01',
  addressLine1: '1 Ayala Avenue',
  city: 'Makati',
  countryOfResidence: 'PH',
  occupation: 'OCC9',
  phoneCountryCode: '+63',
  phoneNumber: '9171234567',
})

console.log(`\noff-ramp smoke — user ${rampUserId.slice(0, 8)}…, payer ${payer.address.slice(0, 8)}…\n`)

await check('an off-ramp call needs a session', async () => {
  const response = await call('GET', '/ramp/banks?country=PH')
  assert(response.status === 401, `expected 401, got ${response.status}`)
  return { status: response.status }
})

await check('a country code outside ISO-3166-1 is refused before the vendor', async () => {
  const response = await call('GET', '/ramp/banks?country=XX', { token: payer.token })
  assert(response.status === 400, `expected 400, got ${response.status}`)
  assert(errorCode(response.body) === 'VALIDATION_FAILED', `code ${String(errorCode(response.body))}`)
  return { status: response.status, code: errorCode(response.body) }
})

await check('a payout account is verified and its holder named', async () => {
  const response = await call('POST', '/ramp/payout-accounts/verify', {
    token: payer.token,
    payload: { country: 'PH', accountNumber: PH_ACCOUNT, bankCode: PH_BANK_CODE },
  })
  assert(response.status === 200, `expected 200, got ${response.status}`)
  const body = response.body as Record<string, unknown>
  assert(body.valid === true, `valid was ${String(body.valid)}`)
  assert(typeof body.accountName === 'string' && body.accountName !== '', 'no account name')
  return { valid: body.valid, accountName: body.accountName }
})

await check('a rejected account number is a 200 with valid=false, not an error', async () => {
  const response = await call('POST', '/ramp/payout-accounts/verify', {
    token: payer.token,
    payload: { country: 'PH', accountNumber: '1234', bankCode: PH_BANK_CODE },
  })
  // Sandbox does not validate accounts, so this asserts the pass-through shape:
  // whatever the vendor says, the route returns 200 and a boolean, never a 500.
  assert(response.status === 200, `expected 200, got ${response.status}`)
  assert(typeof (response.body as Record<string, unknown>).valid === 'boolean', 'valid is not boolean')
  return { status: response.status, valid: (response.body as Record<string, unknown>).valid }
})

// Sandbox answers 502 for the bank list while still quoting payouts, so this
// pins the mapping rather than the data. It should start returning banks when
// Gaian ships the endpoint, and this check will fail loudly when it does.
await check('the bank list maps a sandbox 502 to VENDOR_UNAVAILABLE', async () => {
  const response = await call('GET', '/ramp/banks?country=PH', { token: payer.token })
  assert(response.status === 502, `expected 502, got ${response.status}`)
  assert(
    errorCode(response.body) === 'VENDOR_UNAVAILABLE',
    `code ${String(errorCode(response.body))}`,
  )
  return { status: response.status, code: errorCode(response.body) }
})

// KYC approval is learned by reading the user back; Gaian has no webhook.
let kycStatus = 'NOT_STARTED'
const deadline = Date.now() + KYC_DEADLINE_MS
while (Date.now() < deadline) {
  const status = await call('GET', `/ramp/users/${rampUserId}`, { token: payer.token })
  kycStatus = String((status.body?.user as { kycStatus: string }).kycStatus)
  if (kycStatus === 'APPROVED' || kycStatus === 'REJECTED') break
  await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
}
assert(kycStatus === 'APPROVED', `KYC never approved: ${kycStatus}`)

await check('a sell quote prices fiat out and names where it is paid', async () => {
  const response = await call('POST', '/ramp/sell/quote', {
    token: payer.token,
    payload: { country: 'PH', accountNumber: PH_ACCOUNT, bankCode: PH_BANK_CODE, amount: 10_000 },
  })
  assert(response.status === 200, `expected 200, got ${response.status} ${JSON.stringify(response.body)}`)
  const quote = response.body as Record<string, unknown>
  assert(quote.direction === 'off', `direction ${String(quote.direction)}`)
  assert(quote.fiatCurrency === 'PHP', `fiat currency ${String(quote.fiatCurrency)}`)
  assert(quote.settlementCurrency === 'USDC', `settlement ${String(quote.settlementCurrency)}`)
  const payout = quote.payout as Record<string, unknown>
  assert(payout.accountNumber === PH_MASKED, `payout account ${String(payout.accountNumber)}`)
  assert(payout.bankCode === PH_BANK_CODE, `payout bank ${String(payout.bankCode)}`)
  assert(Number(quote.settlementAmount) > 0, 'settlement amount is not positive')
  return {
    fiat: `${String(quote.fiatAmount)} ${String(quote.fiatCurrency)}`,
    settlement: `${String(quote.settlementAmount)} ${String(quote.settlementCurrency)}`,
    rate: quote.exchangeRate,
  }
})

await check('a payout below the vendor floor is a refusal, not a 500', async () => {
  const response = await call('POST', '/ramp/sell/quote', {
    token: payer.token,
    payload: { country: 'PH', accountNumber: PH_ACCOUNT, bankCode: PH_BANK_CODE, amount: 1 },
  })
  assert(response.status === 400, `expected 400, got ${response.status}`)
  assert(errorCode(response.body) === 'VENDOR_REFUSED', `code ${String(errorCode(response.body))}`)
  return { status: response.status, code: errorCode(response.body) }
})

await check('a corridor this identity cannot transact is refused as KYC', async () => {
  const response = await call('POST', '/ramp/sell/quote', {
    token: payer.token,
    payload: { country: 'VN', accountNumber: PH_ACCOUNT, bankCode: PH_BANK_CODE, amount: 500_000 },
  })
  assert(response.status === 403, `expected 403, got ${response.status}`)
  const code = errorCode(response.body)
  assert(
    code === 'KYC_REQUIRED' || code === 'PAYMENT_NOT_PERMITTED',
    `unexpected code ${String(code)}`,
  )
  return { status: response.status, code }
})

const sellQuote = await call('POST', '/ramp/sell/quote', {
  token: payer.token,
  payload: { country: 'PH', accountNumber: PH_ACCOUNT, bankCode: PH_BANK_CODE, amount: 10_000 },
})
assert(sellQuote.status === 200, `sell quote failed: ${sellQuote.status}`)
const quoteId = String((sellQuote.body as Record<string, unknown>).quoteId)
const quotedSettlement = String((sellQuote.body as Record<string, unknown>).settlementAmount)

const ORDER_KEY = `offramp-${tag}`
const placed = await call('POST', '/ramp/orders', {
  token: payer.token,
  payload: { quoteId },
  key: ORDER_KEY,
})
assert(placed.status === 201, `order failed: ${placed.status} ${JSON.stringify(placed.body)}`)
const order = placed.body?.order as Record<string, unknown>
const orderId = String(order.id)

await check('the order carries the payout the quote named', async () => {
  assert(order.direction === 'off', `direction ${String(order.direction)}`)
  const payout = order.payout as Record<string, unknown>
  assert(payout !== null && typeof payout === 'object', 'no payout on the order')
  assert(payout.accountNumber === PH_MASKED, `account ${String(payout.accountNumber)}`)
  assert(payout.bankCode === PH_BANK_CODE, `bank ${String(payout.bankCode)}`)
  return { direction: order.direction, account: payout.accountNumber }
})

await check('the envelope pays USDC from the payer to the vendor', async () => {
  const encoded = String(order.encodedTransaction)
  const deposit = decodeDepositTransaction(encoded, 'testnet')
  assert(deposit.source === payer.address, `pays from ${deposit.source}`)
  assert(deposit.destination === String(order.depositAddress), 'pays somewhere else')
  assert(deposit.amount === quotedSettlement, `pays ${deposit.amount}, quoted ${quotedSettlement}`)
  assert(deposit.assetCode === 'USDC', `asset ${deposit.assetCode}`)
  return {
    from: deposit.source.slice(0, 8) + '…',
    to: deposit.destination.slice(0, 8) + '…',
    amount: `${deposit.amount} ${deposit.assetCode}`,
  }
})

await check('replaying the key returns the same order', async () => {
  const response = await call('POST', '/ramp/orders', {
    token: payer.token,
    payload: { quoteId },
    key: ORDER_KEY,
  })
  assert(response.status === 200, `expected 200 on replay, got ${response.status}`)
  assert((response.body?.order as Record<string, unknown>).id === orderId, 'a second order was made')
  return { id: orderId, replayed: true }
})

await check('a consumed quote cannot be spent twice', async () => {
  const response = await call('POST', '/ramp/orders', {
    token: payer.token,
    payload: { quoteId },
    key: `offramp-second-${tag}`,
  })
  assert(response.status === 409, `expected 409, got ${response.status}`)
  assert(errorCode(response.body) === 'VENDOR_CONFLICT', `code ${String(errorCode(response.body))}`)
  return { status: response.status, code: errorCode(response.body) }
})

await check('another caller cannot read the payout order', async () => {
  const response = await call('GET', `/ramp/orders/${orderId}`, { token: other.token })
  assert(response.status === 404, `expected 404, got ${response.status}`)
  assert(errorCode(response.body) === 'RAMP_ORDER_NOT_FOUND', `code ${String(errorCode(response.body))}`)
  return { status: response.status }
})

await check('the order reads back awaiting a deposit, still pointing at the bank', async () => {
  const response = await call('GET', `/ramp/orders/${orderId}`, { token: payer.token })
  assert(response.status === 200, `expected 200, got ${response.status}`)
  const read = response.body?.order as Record<string, unknown>
  assert(read.statusLabel === 'awaiting_deposit', `status ${String(read.statusLabel)}`)
  assert(read.direction === 'off', `direction ${String(read.direction)}`)
  assert((read.payout as Record<string, unknown>)?.accountNumber === PH_MASKED, 'payout lost')
  return { statusLabel: read.statusLabel, direction: read.direction }
})

await check('the feed shows the payout with the bank it pays', async () => {
  const response = await call('GET', '/ramp/orders?direction=off', { token: payer.token })
  assert(response.status === 200, `expected 200, got ${response.status}`)
  const orders = response.body?.orders as Array<Record<string, unknown>>
  const mine = orders.find((entry) => entry.id === orderId)
  assert(mine !== undefined, 'the payout order is missing from the feed')
  assert(mine.direction === 'off', `direction ${String(mine.direction)}`)
  assert(
    (mine.payout as Record<string, unknown>)?.accountNumber === PH_MASKED,
    'the feed lost the payout account',
  )
  return { count: orders.length, first: orders[0]?.id }
})

// A second payout, so paging has something to page through: one order proves
// nothing about a cursor, and a page size of one would always look complete.
const secondQuote = await call('POST', '/ramp/sell/quote', {
  token: payer.token,
  payload: { country: 'PH', accountNumber: PH_ACCOUNT, bankCode: PH_BANK_CODE, amount: 12_000 },
})
assert(secondQuote.status === 200, `second quote failed: ${secondQuote.status}`)
const secondOrder = await call('POST', '/ramp/orders', {
  token: payer.token,
  payload: { quoteId: String((secondQuote.body as Record<string, unknown>).quoteId) },
  key: `offramp-second-order-${tag}`,
})
assert(secondOrder.status === 201, `second order failed: ${secondOrder.status}`)
const secondOrderId = String((secondOrder.body?.order as Record<string, unknown>).id)

await check('paging walks every payout exactly once', async () => {
  const first = await call('GET', '/ramp/orders?limit=1&direction=off', { token: payer.token })
  assert(first.status === 200, `expected 200, got ${first.status}`)
  const cursor = first.body?.nextCursor
  assert(typeof cursor === 'string', `expected a cursor, got ${String(cursor)}`)

  const second = await call(
    'GET',
    `/ramp/orders?limit=1&direction=off&cursor=${encodeURIComponent(cursor)}`,
    { token: payer.token },
  )
  assert(second.status === 200, `expected 200, got ${second.status}`)

  const firstId = (first.body?.orders as Array<Record<string, unknown>>)[0]?.id
  const secondId = (second.body?.orders as Array<Record<string, unknown>>)[0]?.id
  assert(firstId !== secondId, 'the second page repeated the first')
  assert(
    [firstId, secondId].sort().join() === [orderId, secondOrderId].sort().join(),
    `paged ${String(firstId)} and ${String(secondId)}, expected the two payouts`,
  )
  // Two orders, page size one: the second page is the end, and says so.
  assert(second.body?.nextCursor === null, 'the last page still offered a cursor')
  return { first: firstId, second: secondId, end: true }
})

// The vendor answers 200 for a failed verification, so `verified` is the only
// honest signal. Run last: a rejected hash may move the order state.
await check('a bogus transaction hash verifies as false, not as success', async () => {
  const response = await call('POST', `/ramp/orders/${orderId}/verify`, {
    token: payer.token,
    payload: { txHash: 'a'.repeat(64) },
  })
  assert(response.status === 200, `expected 200, got ${response.status}`)
  assert(response.body?.verified === false, `verified was ${String(response.body?.verified)}`)
  return { verified: response.body?.verified, statusLabel: response.body?.statusLabel }
})

console.log('')
if (failures === 0) {
  console.log('all checks passed')
} else {
  console.log(`${failures} check(s) failed`)
  process.exitCode = 1
}

await db.close()
