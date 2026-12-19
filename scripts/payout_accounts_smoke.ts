// Saved payout accounts: real routes, real sessions, real Postgres.
// Run: node --env-file=.env scripts/payout_accounts_smoke.ts
//
// No vendor KYC here on purpose. Saving an account calls Gaian's verifyAccount,
// which in sandbox always succeeds and names the holder, so these checks cover
// what this API is responsible for: ownership, masking, the single default, and
// an upsert that a double-submit cannot turn into two rows.
import { Keypair } from '@stellar/stellar-sdk'
import { createAuthService, loadAuthConfig, signMessage } from '../src/auth/index.ts'
import { connect } from '../src/db/index.ts'
import { createIntegrations } from '../src/integrations/index.ts'
import { buildApp } from '../src/http/app.ts'
import { createProfileService } from '../src/profiles/service.ts'
import { createRampService, loadRampConfig } from '../src/ramp/index.ts'
import { createWalletService } from '../src/wallets/service.ts'

/** A Philippine bank BIN and account the sandbox accepts. */
const PH_BANK_CODE = '010530000'
const PH_ACCOUNT = '1234567890'
const PH_ACCOUNT_2 = '9876543210'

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
  options: { payload?: unknown; token?: string } = {},
): Promise<Response> {
  const headers: Record<string, string> = {}
  if (options.token !== undefined) headers.authorization = `Bearer ${options.token}`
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

const owner = await signIn(Keypair.random())
const stranger = await signIn(Keypair.random())

console.log(`\npayout accounts smoke — owner ${owner.address.slice(0, 8)}…\n`)

interface AccountView {
  id: string
  country: string
  bankCode: string
  accountNumberMasked: string
  beneficiaryName: string | null
  isDefault: boolean
}

let firstId = ''
let secondId = ''

await check('the list route needs a session', async () => {
  const response = await call('GET', '/ramp/payout-accounts')
  assert(response.status === 401, `expected 401, got ${response.status}`)
  return { status: response.status }
})

await check('an account with a bad number is refused before it is stored', async () => {
  const response = await call('POST', '/ramp/payout-accounts', {
    token: owner.token,
    payload: { country: 'PH', accountNumber: '12-34', bankCode: PH_BANK_CODE },
  })
  assert(response.status === 400, `expected 400, got ${response.status}`)
  assert(errorCode(response.body) === 'VALIDATION_FAILED', `code ${String(errorCode(response.body))}`)
  return { status: response.status, code: errorCode(response.body) }
})

await check('the first saved account becomes the default, with the number masked', async () => {
  const response = await call('POST', '/ramp/payout-accounts', {
    token: owner.token,
    payload: { country: 'PH', accountNumber: PH_ACCOUNT, bankCode: PH_BANK_CODE },
  })
  assert(response.status === 201, `expected 201, got ${response.status}`)
  const account = response.body?.account as AccountView
  assert(account.isDefault, 'first account was not made default')
  assert(account.accountNumberMasked.endsWith(PH_ACCOUNT.slice(-4)), `mask ${account.accountNumberMasked}`)
  assert(!account.accountNumberMasked.includes(PH_ACCOUNT), 'mask contains the full number')
  assert(!JSON.stringify(response.body).includes(PH_ACCOUNT), 'response leaked the full number')
  firstId = account.id
  return { createdAt: response.status, masked: account.accountNumberMasked, holder: account.beneficiaryName }
})

await check('saving the same account twice keeps one row', async () => {
  const response = await call('POST', '/ramp/payout-accounts', {
    token: owner.token,
    payload: { country: 'PH', accountNumber: PH_ACCOUNT, bankCode: PH_BANK_CODE },
  })
  assert(response.status === 200, `expected 200 on the second save, got ${response.status}`)
  const account = response.body?.account as AccountView
  assert(account.id === firstId, 'a second row was created for the same account')
  const list = await call('GET', '/ramp/payout-accounts', { token: owner.token })
  assert((list.body?.accounts as unknown[]).length === 1, 'list is not one row')
  return { id: account.id.slice(0, 8), rows: 1 }
})

await check('a second account can be promoted, and only one stays default', async () => {
  const created = await call('POST', '/ramp/payout-accounts', {
    token: owner.token,
    payload: { country: 'PH', accountNumber: PH_ACCOUNT_2, bankCode: PH_BANK_CODE },
  })
  assert(created.status === 201, `expected 201, got ${created.status}`)
  secondId = (created.body?.account as AccountView).id

  const promoted = await call('POST', `/ramp/payout-accounts/${secondId}/default`, {
    token: owner.token,
  })
  assert(promoted.status === 200, `expected 200, got ${promoted.status}`)
  assert((promoted.body?.account as AccountView).isDefault, 'promoted account is not default')

  const list = await call('GET', '/ramp/payout-accounts', { token: owner.token })
  const accounts = list.body?.accounts as AccountView[]
  const defaults = accounts.filter((account) => account.isDefault)
  assert(defaults.length === 1, `${defaults.length} defaults`)
  assert(defaults[0]!.id === secondId, 'the wrong account is default')
  assert(accounts[0]!.id === secondId, 'default is not listed first')
  return { defaults: defaults.length, order: accounts.map((a) => a.accountNumberMasked) }
})

await check("another caller cannot see, promote or delete these accounts", async () => {
  const list = await call('GET', '/ramp/payout-accounts', { token: stranger.token })
  assert((list.body?.accounts as unknown[]).length === 0, 'stranger sees someone else’s accounts')

  const promoted = await call('POST', `/ramp/payout-accounts/${firstId}/default`, {
    token: stranger.token,
  })
  assert(promoted.status === 404, `expected 404, got ${promoted.status}`)

  const deleted = await call('DELETE', `/ramp/payout-accounts/${firstId}`, { token: stranger.token })
  assert(deleted.status === 404, `expected 404, got ${deleted.status}`)
  return { list: 0, promote: promoted.status, delete: deleted.status }
})

await check('a saved account is deleted, and the rest survive', async () => {
  const deleted = await call('DELETE', `/ramp/payout-accounts/${firstId}`, { token: owner.token })
  assert(deleted.status === 204, `expected 204, got ${deleted.status}`)

  const again = await call('DELETE', `/ramp/payout-accounts/${firstId}`, { token: owner.token })
  assert(again.status === 404, `expected 404 on the second delete, got ${again.status}`)

  const list = await call('GET', '/ramp/payout-accounts', { token: owner.token })
  const accounts = list.body?.accounts as AccountView[]
  assert(accounts.length === 1 && accounts[0]!.id === secondId, 'the wrong rows survived')
  return { remaining: accounts.length }
})

await check('a payout quote naming an unknown account fails cleanly', async () => {
  const response = await call('POST', '/ramp/sell/quote', {
    token: owner.token,
    payload: { payoutAccountId: '00000000-0000-4000-8000-000000000000', amount: 1000 },
  })
  // The ramp user gate runs first and this keypair never created one.
  assert(
    response.status === 404 || response.status === 409 || response.status === 403,
    `expected a refusal, got ${response.status}`,
  )
  return { status: response.status, code: errorCode(response.body) }
})

await db.query('DELETE FROM ramp_users WHERE owner_address = ANY($1)', [
  [owner.address, stranger.address],
])
await db.query('DELETE FROM profiles WHERE address = ANY($1)', [[owner.address, stranger.address]])

console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} check(s) failed`}\n`)
await db.close()
process.exit(failures === 0 ? 0 : 1)
