// Live ramp checks: real routes, real sessions, real Gaian sandbox.
// Run: node --env-file=.env scripts/ramp_smoke.ts
//
// Gaian has no webhook. The hosted KYC flow ends with a browser redirect to our
// own route, which tells us nothing we can trust; approval is learned by reading
// the user back from Gaian. So the flow under test is: create user -> get link ->
// user completes KYC elsewhere -> poll until the status is terminal.
import { randomUUID } from 'node:crypto'
import { Keypair } from '@stellar/stellar-sdk'
import { createAuthService, loadAuthConfig, signMessage } from '../src/auth/index.ts'
import { connect } from '../src/db/index.ts'
import { decodeDepositTransaction } from '../src/integrations/gaian.ts'
import { createIntegrations } from '../src/integrations/index.ts'
import { buildApp } from '../src/http/app.ts'
import { createProfileService } from '../src/profiles/service.ts'
import { createRampService, loadRampConfig } from '../src/ramp/index.ts'
import { createWalletService } from '../src/wallets/service.ts'

/** Gaian's documented sandbox VietQR: a VND QR, so amounts are read as VND. */
const VIETQR_SANDBOX =
  '00020101021238600010A00000072701300006970407011697040000000000180208QRIBFTTA53037045802VN63047A5B'

const HORIZON = 'https://horizon-testnet.stellar.org'

const KYC_DEADLINE_MS = 45_000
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

function assert(condition: unknown, message: string): void {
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

/** A challenge for one purpose, signed by the key it names. */
async function proofFor(keypair: Keypair, purpose: 'sign-in' | 'link-wallet') {
  const response = await call('POST', '/auth/nonce', {
    payload: { address: keypair.publicKey(), purpose },
  })
  assert(response.status === 200, `nonce failed: ${response.status}`)
  const challenge = response.body as { nonce: string; message: string }
  return { nonce: challenge.nonce, signature: signMessage(keypair, challenge.message) }
}

await app.ready()

const ORDER_KEY = 'ramp-smoke-order-1'

const owner = Keypair.random()
const stranger = Keypair.random()
/** A second address the owner holds, and a Fystack-style one they do not sign for. */
const second = Keypair.random()
const session = await signIn(owner)
const other = await signIn(stranger)
const token = session.token

let rampUserId = ''
let gaianUserId = ''

try {
  await check('ramp routes refuse an anonymous caller', async () => {
    const statuses: number[] = []
    for (const [method, url] of [
      ['POST', '/ramp/users'],
      ['GET', '/ramp/users/00000000-0000-0000-0000-000000000000'],
      ['POST', '/ramp/users/00000000-0000-0000-0000-000000000000/kyc-link'],
      ['GET', '/ramp/users/00000000-0000-0000-0000-000000000000/markets'],
    ] as const) {
      const response = await call(method, url)
      assert(response.status === 401, `${method} ${url} gave ${response.status}`)
      statuses.push(response.status)
    }
    return { statuses }
  })

  await check('a caller gets a Gaian user, unverified', async () => {
    const response = await call('POST', '/ramp/users', { token })
    assert(response.status === 201, `expected 201, got ${response.status} ${JSON.stringify(response.body)}`)
    const user = response.body?.user as Record<string, unknown>
    assert(typeof user.id === 'string', 'no local id')
    assert(typeof user.gaianUserId === 'string' && user.gaianUserId !== '', 'no gaian user id')
    assert(user.kycStatus === 'NOT_STARTED', `kycStatus ${String(user.kycStatus)}`)
    assert(user.kycApproved === false, 'a new user must not be approved')
    rampUserId = user.id as string
    gaianUserId = user.gaianUserId as string
    return { id: rampUserId, gaianUserId, kycStatus: user.kycStatus }
  })

  await check('asking again returns the same user, not a second vendor account', async () => {
    const response = await call('POST', '/ramp/users', { token })
    assert(response.status === 200, `expected 200 on replay, got ${response.status}`)
    const user = response.body?.user as Record<string, unknown>
    assert(user.id === rampUserId, `local id changed: ${String(user.id)}`)
    assert(user.gaianUserId === gaianUserId, `gaian user changed: ${String(user.gaianUserId)}`)
    return { id: user.id, replayed: true }
  })

  await check('status reads are stable within the cache window', async () => {
    const first = await call('GET', `/ramp/users/${rampUserId}`, { token })
    const second = await call('GET', `/ramp/users/${rampUserId}`, { token })
    assert(first.status === 200 && second.status === 200, `statuses ${first.status}/${second.status}`)
    const a = (first.body?.user as Record<string, unknown>).updatedAt
    const b = (second.body?.user as Record<string, unknown>).updatedAt
    assert(a === b, `second read refreshed from the vendor: ${String(a)} -> ${String(b)}`)
    return { updatedAt: a }
  })

  await check('markets report every market as not-approved until KYC clears', async () => {
    const response = await call('GET', `/ramp/users/${rampUserId}/markets`, { token })
    assert(response.status === 200, `expected 200, got ${response.status}`)
    const markets = response.body?.markets as Record<string, { status: string }>
    const statuses = Object.values(markets)
    assert(statuses.length > 0, 'no markets returned')
    assert(
      statuses.every((market) => market.status !== 'APPROVED'),
      `a market was approved before KYC: ${JSON.stringify(markets).slice(0, 160)}`,
    )
    return { markets: statuses.length, status: statuses[0]?.status }
  })

  await check('a KYC link is a time-limited Didit session', async () => {
    const response = await call('POST', `/ramp/users/${rampUserId}/kyc-link`, { token })
    assert(response.status === 200, `expected 200, got ${response.status} ${JSON.stringify(response.body)}`)
    const kycUrl = response.body?.kycUrl as string
    const host = new URL(kycUrl).host
    assert(host === 'verify.didit.me', `unexpected KYC host: ${host}`)
    assert(response.body?.kycStatus === 'NOT_STARTED', `status ${String(response.body?.kycStatus)}`)
    return { host, path: new URL(kycUrl).pathname.split('/')[1] }
  })

  await check('another caller cannot read or link this user', async () => {
    const read = await call('GET', `/ramp/users/${rampUserId}`, { token: other.token })
    const link = await call('POST', `/ramp/users/${rampUserId}/kyc-link`, { token: other.token })
    assert(read.status === 404, `read gave ${read.status}`)
    assert(link.status === 404, `link gave ${link.status}`)
    assert(errorCode(read.body) === 'RAMP_USER_NOT_FOUND', `code ${String(errorCode(read.body))}`)
    return { read: read.status, link: link.status }
  })

  await check('a malformed id is a 404, not a 500', async () => {
    const response = await call('GET', '/ramp/users/not-a-uuid', { token })
    assert(response.status === 404, `expected 404, got ${response.status}`)
    return { status: response.status }
  })

  // The hosted Didit flow needs a browser, so this stands in for the user
  // finishing it: the same state transition, driven through the vendor's own
  // direct-submission endpoint. Approval still has to arrive by polling.
  await check('approval is learned by polling, not pushed to us', async () => {
    const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
    const submitted = await integrations.gaian.submitKyc({
      userId: gaianUserId,
      firstName: 'Smoke',
      lastName: 'Tester',
      email: `ramp_${tag}@aether.test`,
      gender: 'male',
      dateOfBirth: '1990-01-15',
      nationality: 'SG',
      nationalId: `S${tag}`,
      type: 'PASSPORT',
      expiryDate: '2032-01-01',
      addressLine1: '1 Test Road',
      city: 'Singapore',
      countryOfResidence: 'SG',
      occupation: 'OCC9',
      phoneCountryCode: '+65',
      phoneNumber: '81234567',
    })

    const started = Date.now()
    let observed = 'NOT_STARTED'
    let reads = 0
    while (Date.now() - started < KYC_DEADLINE_MS) {
      const response = await call('GET', `/ramp/users/${rampUserId}`, { token })
      assert(response.status === 200, `status read gave ${response.status}`)
      observed = (response.body?.user as Record<string, unknown>).kycStatus as string
      reads += 1
      if (observed === 'APPROVED' || observed === 'REJECTED') break
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
    }

    assert(observed === 'APPROVED', `settled at ${observed} after ${reads} reads`)
    return {
      vendorSaid: submitted.kycStatus,
      observedAfterMs: Date.now() - started,
      reads,
    }
  })

  // Market access is derived from KYC on the vendor side and lands a moment
  // after the user status flips, so this converges within the same deadline
  // instead of reading once and failing on the gap.
  await check('markets open once KYC is approved', async () => {
    const started = Date.now()
    let markets: Record<string, { status: string }> = {}
    let reads = 0

    while (Date.now() - started < KYC_DEADLINE_MS) {
      const response = await call('GET', `/ramp/users/${rampUserId}/markets`, { token })
      assert(response.status === 200, `expected 200, got ${response.status} ${JSON.stringify(response.body)}`)
      markets = response.body?.markets as Record<string, { status: string }>
      reads += 1
      const statuses = Object.values(markets)
      if (statuses.length > 0 && statuses.every((market) => market.status === 'APPROVED')) break
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
    }

    const statuses = Object.values(markets)
    assert(statuses.length > 0, 'no markets returned')
    assert(
      statuses.every((market) => market.status === 'APPROVED'),
      `not all markets approved after ${reads} reads: ${JSON.stringify(markets).slice(0, 160)}`,
    )
    return { markets: statuses.length, status: 'APPROVED', reads, afterMs: Date.now() - started }
  })

  await check('the approved status is served from our own row', async () => {
    const response = await call('GET', `/ramp/users/${rampUserId}`, { token })
    const user = response.body?.user as Record<string, unknown>
    assert(user.kycStatus === 'APPROVED', `status ${String(user.kycStatus)}`)
    assert(user.kycApproved === true, 'kycApproved flag did not follow the status')
    return { kycStatus: user.kycStatus, kycApproved: user.kycApproved }
  })

  let quoteId = ''
  let orderId = ''

  // Gaian builds the deposit transaction with the payer's address as source, so
  // it has to read that account's sequence number from Horizon. An address that
  // was never funded has no sequence number, and the vendor answers with a bare
  // 500 that says nothing about the cause.
  await check('the payer account is activated before an order is possible', async () => {
    const funded = await fetch(`${HORIZON.replace('horizon-testnet', 'friendbot')}?addr=${session.address}`)
    assert(funded.ok, `friendbot gave ${funded.status}`)
    await new Promise((resolve) => setTimeout(resolve, 2_000))
    const account = await fetch(`${HORIZON}/accounts/${session.address}`)
    assert(account.status === 200, `account not on chain: ${account.status}`)
    return { address: session.address.slice(0, 8) + '…', horizon: account.status }
  })

  await check('a quote prices the QR in its own currency', async () => {
    const response = await call('POST', '/ramp/quote', {
      token,
      payload: { qrString: VIETQR_SANDBOX, amount: 20_000 },
    })
    assert(response.status === 200, `expected 200, got ${response.status} ${JSON.stringify(response.body)}`)
    const quote = response.body as Record<string, unknown>
    assert(typeof quote.quoteId === 'string' && quote.quoteId !== '', 'no quoteId')
    assert(quote.fiatCurrency === 'VND', `fiatCurrency ${String(quote.fiatCurrency)}`)
    assert(Number(quote.fiatAmount) === 20_000, `fiatAmount ${String(quote.fiatAmount)}`)
    assert(quote.settlementCurrency === 'USDC', `settlementCurrency ${String(quote.settlementCurrency)}`)
    assert(Number(quote.settlementAmount) > 0, 'settlementAmount must be positive')
    quoteId = quote.quoteId as string
    return {
      fiat: `${String(quote.fiatAmount)} ${String(quote.fiatCurrency)}`,
      settles: `${String(quote.settlementAmount)} ${String(quote.settlementCurrency)}`,
      rate: quote.exchangeRate,
      route: quote.route,
    }
  })

  await check('the vendor floor reaches the caller as a refusal, not a 500', async () => {
    const response = await call('POST', '/ramp/quote', {
      token,
      payload: { qrString: VIETQR_SANDBOX, amount: 1_000 },
    })
    assert(response.status === 400, `expected 400, got ${response.status}`)
    assert(errorCode(response.body) === 'VENDOR_REFUSED', `code ${String(errorCode(response.body))}`)
    return { status: response.status, code: errorCode(response.body) }
  })

  await check('an order needs an Idempotency-Key', async () => {
    const response = await call('POST', '/ramp/orders', { token, payload: { quoteId } })
    assert(response.status === 400, `expected 400, got ${response.status}`)
    return { status: response.status, code: errorCode(response.body) }
  })

  await check('an order cannot spend a quote that is not the caller\'s', async () => {
    // The stranger needs a ramp user of their own, otherwise the route stops at
    // the missing user and never looks at the quote.
    const theirs = await call('POST', '/ramp/users', { token: other.token })
    assert(theirs.status === 201, `stranger could not get a ramp user: ${theirs.status}`)

    const response = await call('POST', '/ramp/orders', {
      token: other.token,
      payload: { quoteId },
      key: 'ramp-foreign-quote-1',
    })
    assert(response.status === 404, `expected 404, got ${response.status}`)
    assert(errorCode(response.body) === 'RAMP_QUOTE_NOT_FOUND', `code ${String(errorCode(response.body))}`)
    return { status: response.status, code: errorCode(response.body) }
  })

  await check('an order returns a transaction the payer can sign', async () => {
    const response = await call('POST', '/ramp/orders', {
      token,
      payload: { quoteId },
      key: ORDER_KEY,
    })
    assert(response.status === 201, `expected 201, got ${response.status} ${JSON.stringify(response.body)}`)
    const order = response.body?.order as Record<string, unknown>
    assert(typeof order.id === 'string', 'no local order id')
    assert(typeof order.encodedTransaction === 'string', 'no unsigned transaction')
    assert(order.statusLabel === 'awaiting_deposit', `statusLabel ${String(order.statusLabel)}`)
    assert(order.terminal === false, 'a fresh order must not be terminal')
    assert(typeof order.memo === 'string' && order.memo !== '', 'no memo')

    // The envelope is what actually moves money, so it is checked field by
    // field rather than trusted because the vendor sent it.
    const deposit = decodeDepositTransaction(order.encodedTransaction as string, 'testnet')
    assert(deposit.source === session.address, `pays from ${deposit.source}, not the caller`)
    assert(deposit.destination === order.depositAddress, 'destination is not the deposit address')
    assert(deposit.memo === order.memo, `memo mismatch: ${String(deposit.memo)}`)
    assert(deposit.assetCode === 'USDC', `asset ${deposit.assetCode}`)
    assert(Number(deposit.amount) > 0, 'deposit amount must be positive')
    orderId = order.id as string
    return {
      statusLabel: order.statusLabel,
      paysFrom: deposit.source.slice(0, 8) + '…',
      amount: `${deposit.amount} ${deposit.assetCode}`,
      memo: deposit.memo,
    }
  })

  await check('replaying the key returns the same order', async () => {
    const response = await call('POST', '/ramp/orders', { token, payload: { quoteId }, key: ORDER_KEY })
    assert(response.status === 200, `expected 200 on replay, got ${response.status}`)
    assert((response.body?.order as Record<string, unknown>).id === orderId, 'a second order was created')
    return { id: orderId, replayed: true }
  })

  await check('reusing the key for a different quote is a conflict', async () => {
    const response = await call('POST', '/ramp/orders', {
      token,
      payload: { quoteId: 'some-other-quote' },
      key: ORDER_KEY,
    })
    assert(response.status === 409, `expected 409, got ${response.status}`)
    assert(
      errorCode(response.body) === 'IDEMPOTENCY_KEY_REUSED',
      `code ${String(errorCode(response.body))}`,
    )
    return { status: response.status, code: errorCode(response.body) }
  })

  await check('another caller cannot read the order', async () => {
    const response = await call('GET', `/ramp/orders/${orderId}`, { token: other.token })
    assert(response.status === 404, `expected 404, got ${response.status}`)
    assert(errorCode(response.body) === 'RAMP_ORDER_NOT_FOUND', `code ${String(errorCode(response.body))}`)
    return { status: response.status }
  })

  await check('order reads are stable within the cache window', async () => {
    const first = await call('GET', `/ramp/orders/${orderId}`, { token })
    const second = await call('GET', `/ramp/orders/${orderId}`, { token })
    const a = (first.body?.order as Record<string, unknown>).updatedAt
    const b = (second.body?.order as Record<string, unknown>).updatedAt
    assert(a === b, `second read refreshed from the vendor: ${String(a)} -> ${String(b)}`)
    return { updatedAt: a }
  })

  await check('the feed lists this caller\'s orders, newest first', async () => {
    const response = await call('GET', '/ramp/orders', { token })
    assert(response.status === 200, `expected 200, got ${response.status}`)
    const orders = response.body?.orders as Array<Record<string, unknown>>
    assert(Array.isArray(orders), 'orders is not an array')
    assert(
      orders.some((order) => order.id === orderId),
      'the order just placed is missing from the feed',
    )
    const stamps = orders.map((order) => String(order.createdAt))
    const sorted = [...stamps].sort().reverse()
    assert(stamps.join() === sorted.join(), 'the feed is not newest first')
    return { count: orders.length, newest: orders[0]?.id }
  })

  await check('another caller\'s feed is empty, not shared', async () => {
    const response = await call('GET', '/ramp/orders', { token: other.token })
    assert(response.status === 200, `expected 200, got ${response.status}`)
    const orders = response.body?.orders as unknown[]
    assert(orders.length === 0, `${orders.length} orders leaked to another caller`)
    return { count: orders.length }
  })

  await check('a cursor this API did not issue is refused', async () => {
    const response = await call('GET', '/ramp/orders?cursor=not-a-cursor', { token })
    assert(response.status === 400, `expected 400, got ${response.status}`)
    assert(errorCode(response.body) === 'VALIDATION_FAILED', `code ${String(errorCode(response.body))}`)
    return { status: response.status, code: errorCode(response.body) }
  })

  await check('the direction filter keeps payouts out of the on-ramp feed', async () => {
    const response = await call('GET', '/ramp/orders?direction=off', { token })
    assert(response.status === 200, `expected 200, got ${response.status}`)
    const orders = response.body?.orders as Array<Record<string, unknown>>
    assert(orders.every((order) => order.direction === 'off'), 'an on-ramp order passed the filter')
    return { count: orders.length }
  })

  // The vendor answers 200 for a failed verification, so the only honest signal
  // is the `verified` flag. Run last: a rejected hash may move the order state.
  await check('a bogus transaction hash verifies as false, not as success', async () => {
    const response = await call('POST', `/ramp/orders/${orderId}/verify`, {
      token,
      payload: { txHash: 'a'.repeat(64) },
    })
    assert(response.status === 200, `expected 200, got ${response.status} ${JSON.stringify(response.body)}`)
    assert(response.body?.verified === false, `verified was ${String(response.body?.verified)}`)
    return { verified: response.body?.verified, message: response.body?.message }
  })

  await check('a wallet link needs the key, not just the address', async () => {
    // A real challenge for the second address, signed by the owner's key: the
    // caller controls one of these keys and not the other.
    const challenge = await call('POST', '/auth/nonce', {
      payload: { address: second.publicKey(), purpose: 'link-wallet' },
    })
    assert(challenge.status === 200, `nonce failed: ${challenge.status}`)
    const { nonce, message } = challenge.body as { nonce: string; message: string }

    const response = await call('POST', `/ramp/users/${rampUserId}/wallet`, {
      token,
      payload: { address: second.publicKey(), nonce, signature: signMessage(owner, message) },
    })
    assert(response.status === 401, `expected 401, got ${response.status} ${JSON.stringify(response.body)}`)
    assert(errorCode(response.body) === 'INVALID_SIGNATURE', `code ${String(errorCode(response.body))}`)
    return { status: response.status, code: errorCode(response.body) }
  })

  // The point of binding a purpose into the challenge: a signature the user gave
  // to sign in must not be spendable on attaching their address to a ramp user.
  await check('a sign-in signature cannot be replayed as a wallet link', async () => {
    const proof = await proofFor(second, 'sign-in')
    const response = await call('POST', `/ramp/users/${rampUserId}/wallet`, {
      token,
      payload: { address: second.publicKey(), nonce: proof.nonce, signature: proof.signature },
    })
    assert(response.status === 401, `expected 401, got ${response.status} ${JSON.stringify(response.body)}`)
    assert(errorCode(response.body) === 'NONCE_NOT_FOUND', `code ${String(errorCode(response.body))}`)
    return { status: response.status, code: errorCode(response.body), signedFor: 'sign-in' }
  })

  await check('an address Fystack holds is refused before any vendor call', async () => {
    const custodied = Keypair.random().publicKey()
    await db.query(
      `INSERT INTO wallets (owner_address, fystack_wallet_id, address, status, reference_id, request_hash)
       VALUES ($1, $2, $3, 'ready', 'ramp-smoke-custody', 'ramp-smoke-custody')`,
      [session.address, randomUUID(), custodied],
    )

    const proof = await proofFor(second, 'link-wallet')
    const response = await call('POST', `/ramp/users/${rampUserId}/wallet`, {
      token,
      payload: { address: custodied, nonce: proof.nonce, signature: proof.signature },
    })
    assert(response.status === 400, `expected 400, got ${response.status}`)
    assert(
      errorCode(response.body) === 'ADDRESS_NOT_SELF_CUSTODIED',
      `code ${String(errorCode(response.body))}`,
    )
    return { status: response.status, code: errorCode(response.body) }
  })

  await check('a second self-custodied address links, and settlement is named', async () => {
    const proof = await proofFor(second, 'link-wallet')
    const response = await call('POST', `/ramp/users/${rampUserId}/wallet`, {
      token,
      payload: { address: second.publicKey(), nonce: proof.nonce, signature: proof.signature },
    })
    assert(response.status === 200, `expected 200, got ${response.status} ${JSON.stringify(response.body)}`)
    const wallet = response.body?.wallet as Record<string, unknown>
    assert(wallet.address === second.publicKey(), `address ${String(wallet.address)}`)
    // Gaian keeps the first wallet primary forever, so a newly linked one is not.
    assert(wallet.isPrimary === false, 'a second wallet cannot become primary')
    assert(
      wallet.settlementAddress === session.address,
      `settlementAddress ${String(wallet.settlementAddress)} is not the original address`,
    )
    return {
      linked: String(wallet.address).slice(0, 8) + '…',
      isPrimary: wallet.isPrimary,
      settlementAddress: String(wallet.settlementAddress).slice(0, 8) + '…',
    }
  })

  await check('linking the same address again is idempotent', async () => {
    const proof = await proofFor(second, 'link-wallet')
    const response = await call('POST', `/ramp/users/${rampUserId}/wallet`, {
      token,
      payload: { address: second.publicKey(), nonce: proof.nonce, signature: proof.signature },
    })
    assert(response.status === 200, `expected 200, got ${response.status} ${JSON.stringify(response.body)}`)
    const wallet = response.body?.wallet as Record<string, unknown>
    assert(wallet.isPrimary === false, 'isPrimary changed on replay')
    return { status: response.status, isPrimary: wallet.isPrimary }
  })

  // KYC belongs to the person, not the address: the second wallet must not be
  // told to verify again, and must not need to wait out a refresh to find out.
  await check('a linked address inherits the verified identity', async () => {
    const linked = await signIn(second)
    const created = await call('POST', '/ramp/users', { token: linked.token })
    assert(created.status === 201, `expected 201, got ${created.status} ${JSON.stringify(created.body)}`)
    const user = created.body?.user as Record<string, unknown>
    assert(user.gaianUserId === gaianUserId, 'not the same vendor identity')
    assert(user.id !== rampUserId, 'should be its own local row, not the first address row')
    assert(user.kycStatus === 'APPROVED', `kycStatus ${String(user.kycStatus)}`)
    assert(user.kycApproved === true, 'approved flag did not carry over')
    return { kycStatus: user.kycStatus, verifiedAgain: false, ownRow: true }
  })

  await check('an address already linked to another identity is refused', async () => {
    // The stranger signed in, so their address already belongs to their own user.
    const proof = await proofFor(stranger, 'link-wallet')
    const response = await call('POST', `/ramp/users/${rampUserId}/wallet`, {
      token,
      payload: { address: stranger.publicKey(), nonce: proof.nonce, signature: proof.signature },
    })
    assert(response.status === 409, `expected 409, got ${response.status} ${JSON.stringify(response.body)}`)
    assert(errorCode(response.body) === 'ADDRESS_ALREADY_LINKED', `code ${String(errorCode(response.body))}`)
    return { status: response.status, code: errorCode(response.body) }
  })

  // The whole reason this route reports `settlementAddress`: linking must not
  // quietly change where a payment is built from, and if the vendor ever changes
  // that, this check fails instead of the money going somewhere unexpected.
  await check('a linked wallet does not move settlement', async () => {
    const quote = await call('POST', '/ramp/quote', {
      token,
      payload: { qrString: VIETQR_SANDBOX, amount: 21_000 },
    })
    assert(quote.status === 200, `quote failed: ${quote.status}`)
    const response = await call('POST', '/ramp/orders', {
      token,
      payload: { quoteId: (quote.body as { quoteId: string }).quoteId },
      key: 'ramp-smoke-order-2',
    })
    assert(response.status === 201, `expected 201, got ${response.status} ${JSON.stringify(response.body)}`)

    const order = response.body?.order as Record<string, unknown>
    const deposit = decodeDepositTransaction(order.encodedTransaction as string, 'testnet')
    assert(deposit.source === session.address, `now pays from ${deposit.source}`)
    assert(deposit.source !== second.publicKey(), 'the linked wallet became the payer')
    return { paysFrom: deposit.source.slice(0, 8) + '…', still: 'the original address' }
  })
} finally {
  for (const address of [session.address, other.address, second.publicKey()]) {
    await db.query('DELETE FROM ramp_orders WHERE owner_address = $1', [address])
    await db.query('DELETE FROM ramp_quotes WHERE owner_address = $1', [address])
    await db.query('DELETE FROM ramp_users WHERE owner_address = $1', [address])
    await db.query('DELETE FROM sessions WHERE address = $1', [address])
    await db.query('DELETE FROM profiles WHERE address = $1', [address])
    await db.query('DELETE FROM auth_nonces WHERE address = $1', [address])
  }
  console.log('cleaned throwaway ramp users')
  console.log('note: the Gaian sandbox user and its linked wallets are vendor-side and cannot be deleted')

  await app.close()
  await db.close()
}

console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
