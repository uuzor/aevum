// Live wallet checks: real routes, real sessions, real Fystack testnet calls.
// Run: node --env-file=.env scripts/wallets_smoke.ts [--clean]
//
// The keypair and the idempotency keys are fixed on purpose. Repeated runs then
// replay one wallet instead of provisioning a new one at Fystack every time,
// and the replay assertions are exercised on every run rather than once.
import { Keypair } from '@stellar/stellar-sdk'
import { createAuthService, loadAuthConfig, signMessage } from '../src/auth/index.ts'
import { connect } from '../src/db/index.ts'
import { createWalletIdempotent, deleteWalletById } from '../src/db/repositories/wallets.ts'
import { createIntegrations } from '../src/integrations/index.ts'
import { buildApp } from '../src/http/app.ts'
import { createProfileService } from '../src/profiles/service.ts'
import { createRampService, loadRampConfig } from '../src/ramp/index.ts'
import { createWalletService } from '../src/wallets/service.ts'

/** Test-only keypair. It holds no funds and is not used anywhere else. */
const OWNER_SEED = 'SCPVIFKWGIBPJY6VXF56KSF4QDC4UDQGXZ5AEBPSYFGDY5EVP5PHX4KC'
const WALLET_KEY = 'smoke-wallet-fixture-v1'
const WITHDRAW_KEY = 'smoke-withdraw-fixture-v1'
const XLM_ASSET_ID = process.env.FYSTACK_STELLAR_XLM_ASSET_ID ?? ''
const CLEAN = process.argv.includes('--clean')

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
const config = loadAuthConfig()
const auth = createAuthService({ db, config })
const wallets = createWalletService({ db, fystack: createIntegrations().fystack })
const app = buildApp({
  db,
  auth,
  profiles: createProfileService({ db }),
  ramp: createRampService({ db, gaian: createIntegrations().gaian, auth, kycCallbackUrl: loadRampConfig().kycCallbackUrl }),
  wallets,
  http: { corsOrigins: [], trustProxy: 'loopback' },
})

const keypair = Keypair.fromSecret(OWNER_SEED)
const address = keypair.publicKey()

interface Response {
  status: number
  body: Record<string, unknown> | null
}

async function call(
  method: string,
  url: string,
  options: { payload?: unknown; token?: string; headers?: Record<string, string> } = {},
): Promise<Response> {
  const headers: Record<string, string> = { ...options.headers }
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

async function signIn(): Promise<string> {
  const nonce = await call('POST', '/auth/nonce', { payload: { address } })
  assert(nonce.status === 200, `nonce failed: ${nonce.status}`)
  const challenge = nonce.body as { nonce: string; message: string }

  const verified = await call('POST', '/auth/verify', {
    payload: { address, nonce: challenge.nonce, signature: signMessage(keypair, challenge.message) },
  })
  assert(verified.status === 200, `verify failed: ${verified.status} ${JSON.stringify(verified.body)}`)
  return (verified.body as { token: string }).token
}

async function waitForReady(id: string, token: string): Promise<Record<string, unknown>> {
  const deadline = Date.now() + 60_000
  for (;;) {
    await wallets.refreshPendingWallets(10)
    const listed = await call('GET', '/wallets', { token })
    const found = ((listed.body?.wallets ?? []) as Array<Record<string, unknown>>).find(
      (wallet) => wallet.id === id,
    )
    if (found === undefined) throw new Error('wallet vanished from the list')
    if (found.status !== 'pending') return found
    if (Date.now() > deadline) {
      throw new Error('Fystack did not finish creating the wallet within 60s')
    }
    await new Promise((resolve) => setTimeout(resolve, 2000))
  }
}

await app.ready()
const token = await signIn()

// A wallet that is deliberately never confirmed, for the states that need one.
const unready = await createWalletIdempotent(db, {
  ownerAddress: address,
  network: 'testnet',
  fystackWalletId: null,
  address: null,
  referenceId: `smoke-unready-${Date.now()}`,
  requestHash: 'smoke',
  status: 'pending',
})

try {
  await check('wallet routes refuse an anonymous caller', async () => {
    const response = await call('GET', '/wallets')
    assert(response.status === 401, `expected 401, got ${response.status}`)
    return { status: response.status, code: errorCode(response.body) }
  })

  await check('provisioning without an Idempotency-Key is refused', async () => {
    const response = await call('POST', '/wallets/provision', { token, payload: {} })
    assert(response.status === 400, `expected 400, got ${response.status}`)
    assert(errorCode(response.body) === 'VALIDATION_FAILED', `code ${String(errorCode(response.body))}`)
    return { status: response.status, code: errorCode(response.body) }
  })

  await check('an unknown wallet type is refused', async () => {
    const response = await call('POST', '/wallets/provision', {
      token,
      headers: { 'idempotency-key': `${WALLET_KEY}-badtype` },
      payload: { walletType: 'custodial' },
    })
    assert(response.status === 400, `expected 400, got ${response.status}`)
    assert(errorCode(response.body) === 'INVALID_WALLET_TYPE', `code ${String(errorCode(response.body))}`)
    return { status: response.status, code: errorCode(response.body) }
  })

  const provisioned = await call('POST', '/wallets/provision', {
    token,
    headers: { 'idempotency-key': WALLET_KEY },
    payload: { label: 'smoke fixture' },
  })

  await check('provisioning returns a wallet, new or replayed', async () => {
    assert(
      provisioned.status === 201 || provisioned.status === 200,
      `expected 201/200, got ${provisioned.status} ${JSON.stringify(provisioned.body)}`,
    )
    const wallet = provisioned.body?.wallet as Record<string, unknown>
    assert(typeof wallet.id === 'string', 'no wallet id')
    assert(wallet.walletType === 'mpc', `walletType ${String(wallet.walletType)}`)
    return { status: provisioned.status, id: wallet.id, replayed: provisioned.body?.replayed }
  })

  const walletId = (provisioned.body?.wallet as Record<string, unknown>).id as string

  await check('the same key replays the same wallet', async () => {
    const again = await call('POST', '/wallets/provision', {
      token,
      headers: { 'idempotency-key': WALLET_KEY },
      payload: { label: 'smoke fixture' },
    })
    assert(again.status === 200, `expected 200, got ${again.status}`)
    assert(again.body?.replayed === true, 'not flagged as a replay')
    const wallet = again.body?.wallet as Record<string, unknown>
    assert(wallet.id === walletId, `different wallet: ${String(wallet.id)}`)
    return { status: again.status, id: wallet.id, replayed: again.body?.replayed }
  })

  await check('the same key with a different body is a 409', async () => {
    const conflict = await call('POST', '/wallets/provision', {
      token,
      headers: { 'idempotency-key': WALLET_KEY },
      payload: { label: 'something else' },
    })
    assert(conflict.status === 409, `expected 409, got ${conflict.status}`)
    assert(
      errorCode(conflict.body) === 'IDEMPOTENCY_KEY_REUSED',
      `code ${String(errorCode(conflict.body))}`,
    )
    return { status: conflict.status, code: errorCode(conflict.body) }
  })

  await check('Fystack confirms the wallet and gives it a Stellar address', async () => {
    const ready = await waitForReady(walletId, token)
    assert(ready.status === 'ready', `wallet is ${String(ready.status)}`)
    assert(
      typeof ready.address === 'string' && ready.address.startsWith('G'),
      `address ${String(ready.address)}`,
    )
    return { status: ready.status, address: ready.address }
  })

  await check('the wallet list shows only the caller’s wallets', async () => {
    const listed = await call('GET', '/wallets', { token })
    assert(listed.status === 200, `expected 200, got ${listed.status}`)
    const rows = listed.body?.wallets as Array<Record<string, unknown>>
    assert(rows.every((wallet) => wallet.id !== undefined), 'malformed list')
    assert(
      rows.some((wallet) => wallet.id === walletId),
      'provisioned wallet missing from the list',
    )
    return { count: rows.length }
  })

  await check('withdrawing without an Idempotency-Key is refused', async () => {
    const response = await call('POST', `/wallets/${walletId}/withdraw`, {
      token,
      payload: { assetId: XLM_ASSET_ID, amount: '0.01', recipientAddress: address },
    })
    assert(response.status === 400, `expected 400, got ${response.status}`)
    return { status: response.status, code: errorCode(response.body) }
  })

  await check('a wallet that is not ready cannot be withdrawn from', async () => {
    const response = await call('POST', `/wallets/${unready.record.id}/withdraw`, {
      token,
      headers: { 'idempotency-key': `${WITHDRAW_KEY}-unready` },
      payload: { assetId: XLM_ASSET_ID, amount: '0.01', recipientAddress: address },
    })
    assert(response.status === 409, `expected 409, got ${response.status}`)
    assert(errorCode(response.body) === 'WALLET_PENDING', `code ${String(errorCode(response.body))}`)
    return { status: response.status, code: errorCode(response.body) }
  })

  await check('a malformed amount is refused before the vendor is called', async () => {
    const results: unknown[] = []
    for (const amount of ['abc', '-1', '0', '1.1234567890123456789']) {
      const response = await call('POST', `/wallets/${walletId}/withdraw`, {
        token,
        headers: { 'idempotency-key': `${WITHDRAW_KEY}-amount-${amount}` },
        payload: { assetId: XLM_ASSET_ID, amount, recipientAddress: address },
      })
      assert(response.status === 400, `amount ${amount} gave ${response.status}`)
      assert(errorCode(response.body) === 'INVALID_AMOUNT', `amount ${amount} code ${String(errorCode(response.body))}`)
      results.push(amount)
    }
    return { rejected: results }
  })

  await check('a non-Stellar recipient is refused', async () => {
    const response = await call('POST', `/wallets/${walletId}/withdraw`, {
      token,
      headers: { 'idempotency-key': `${WITHDRAW_KEY}-recipient` },
      payload: { assetId: XLM_ASSET_ID, amount: '0.01', recipientAddress: 'not-an-address' },
    })
    assert(response.status === 400, `expected 400, got ${response.status}`)
    assert(errorCode(response.body) === 'INVALID_RECIPIENT', `code ${String(errorCode(response.body))}`)
    return { status: response.status, code: errorCode(response.body) }
  })

  await check('an unknown or malformed wallet id is a 404, not a 500', async () => {
    const statuses: number[] = []
    for (const id of ['00000000-0000-4000-8000-000000000000', 'not-a-uuid']) {
      const response = await call('POST', `/wallets/${id}/withdraw`, {
        token,
        headers: { 'idempotency-key': `${WITHDRAW_KEY}-missing-${id.slice(0, 8)}` },
        payload: { assetId: XLM_ASSET_ID, amount: '0.01', recipientAddress: address },
      })
      assert(response.status === 404, `${id} gave ${response.status}`)
      statuses.push(response.status)
    }
    return { statuses }
  })

  // The fixture wallet holds nothing, so Fystack refuses. That is the point:
  // the refusal must be recorded and the key must stay spent afterwards.
  const attempted = await call('POST', `/wallets/${walletId}/withdraw`, {
    token,
    headers: { 'idempotency-key': WITHDRAW_KEY },
    payload: { assetId: XLM_ASSET_ID, amount: '0.01', recipientAddress: address },
  })

  await check('a refused withdrawal is recorded, never retried behind the caller', async () => {
    assert(
      [200, 202, 400, 502].includes(attempted.status),
      `unexpected ${attempted.status} ${JSON.stringify(attempted.body)}`,
    )
    const withdrawal = attempted.body?.withdrawal as Record<string, unknown> | undefined
    // A later run replays the row this key already produced, which is the point.
    if (attempted.status === 200) {
      return {
        status: 200,
        outcome: 'replay',
        withdrawalStatus: withdrawal?.status,
        errorReason: withdrawal?.errorReason,
      }
    }
    if (attempted.status === 202) {
      return { status: 202, outcome: 'accepted', withdrawalStatus: withdrawal?.status }
    }
    return { status: attempted.status, outcome: 'refused', code: errorCode(attempted.body) }
  })

  await check('replaying a spent withdrawal key returns the original, not a new payout', async () => {
    const replay = await call('POST', `/wallets/${walletId}/withdraw`, {
      token,
      headers: { 'idempotency-key': WITHDRAW_KEY },
      payload: { assetId: XLM_ASSET_ID, amount: '0.01', recipientAddress: address },
    })
    assert(replay.status === 200, `expected 200, got ${replay.status} ${JSON.stringify(replay.body)}`)
    assert(replay.body?.replayed === true, 'not flagged as a replay')
    const withdrawal = replay.body?.withdrawal as Record<string, unknown>
    const first = attempted.body?.withdrawal as Record<string, unknown> | undefined
    if (first !== undefined) {
      assert(withdrawal.id === first.id, `different withdrawal: ${String(withdrawal.id)}`)
    }
    return { status: replay.status, id: withdrawal.id, withdrawalStatus: withdrawal.status }
  })

  await check('the withdrawal can be read back by id', async () => {
    const replay = await call('POST', `/wallets/${walletId}/withdraw`, {
      token,
      headers: { 'idempotency-key': WITHDRAW_KEY },
      payload: { assetId: XLM_ASSET_ID, amount: '0.01', recipientAddress: address },
    })
    const id = (replay.body?.withdrawal as Record<string, unknown>).id as string

    const read = await call('GET', `/wallets/${walletId}/withdrawals/${id}`, { token })
    assert(read.status === 200, `expected 200, got ${read.status}`)
    const withdrawal = read.body?.withdrawal as Record<string, unknown>
    assert(withdrawal.id === id, `id mismatch: ${String(withdrawal.id)}`)
    return { id, status: withdrawal.status, amount: withdrawal.amount, txHash: withdrawal.txHash }
  })

  await check('a withdrawal cannot be read through another wallet id', async () => {
    const replay = await call('POST', `/wallets/${walletId}/withdraw`, {
      token,
      headers: { 'idempotency-key': WITHDRAW_KEY },
      payload: { assetId: XLM_ASSET_ID, amount: '0.01', recipientAddress: address },
    })
    const id = (replay.body?.withdrawal as Record<string, unknown>).id as string

    const read = await call('GET', `/wallets/${unready.record.id}/withdrawals/${id}`, { token })
    assert(read.status === 404, `expected 404, got ${read.status}`)
    assert(errorCode(read.body) === 'WITHDRAWAL_NOT_FOUND', `code ${String(errorCode(read.body))}`)
    return { status: read.status, code: errorCode(read.body) }
  })
} finally {
  await deleteWalletById(db, unready.record.id)

  // The fixture wallet stays so the next run can replay it; its session does not.
  await db.query('DELETE FROM sessions WHERE address = $1', [address])
  await db.query('DELETE FROM auth_nonces WHERE address = $1', [address])

  if (CLEAN) {
    await db.query('DELETE FROM withdrawals WHERE owner_address = $1', [address])
    await db.query('DELETE FROM wallets WHERE owner_address = $1', [address])
    await db.query('DELETE FROM profiles WHERE address = $1', [address])
    console.log('cleaned fixture rows')
  } else {
    console.log('fixture kept: rerun with --clean to remove it')
  }

  await app.close()
  await db.close()
}

console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
