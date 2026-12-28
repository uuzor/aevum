// End-to-end auth check: real routes, real signatures, real sessions, real Neon.
// Run: node --env-file=.env scripts/auth_smoke.ts
import { Keypair } from '@stellar/stellar-sdk'
import { createAuthService, createTokenSigner, loadAuthConfig, signMessage } from '../src/auth/index.ts'
import { connect } from '../src/db/index.ts'
import { IdempotencyConflictError } from '../src/db/errors.ts'
import { createIntegrations } from '../src/integrations/index.ts'
import { buildApp } from '../src/http/app.ts'
import { createProfileService } from '../src/profiles/service.ts'
import { createRampService, loadRampConfig } from '../src/ramp/index.ts'
import { createWalletService } from '../src/wallets/service.ts'

const TEST_ORIGIN = 'https://app.aether.test'

let failures = 0

function pass(name: string, detail?: unknown): void {
  console.log(`PASS ${name}`)
  if (detail !== undefined) console.log(`     ${JSON.stringify(detail).slice(0, 240)}`)
}

function fail(name: string, error: unknown): void {
  failures += 1
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
  console.log(`FAIL ${name}\n     ${message}`)
}

async function check(name: string, fn: () => unknown): Promise<void> {
  try {
    pass(name, await fn())
  } catch (error) {
    fail(name, error)
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

const db = connect()
const config = loadAuthConfig()

// A run killed mid-flight (closed pipe, CI timeout) never reaches its cleanup.
// Clearing already-expired nonces lets repeated runs converge on a clean table.
await db.query(`DELETE FROM auth_nonces WHERE expires_at < now()`)

const auth = createAuthService({ db, config })
// Never exercised here; the app needs the dependencies to register its routes.
const profiles = createProfileService({ db })
const wallets = createWalletService({ db, fystack: createIntegrations().fystack })
const app = buildApp({
  db,
  auth,
  profiles,
  ramp: createRampService({ db, gaian: createIntegrations().gaian, auth, kycCallbackUrl: loadRampConfig().kycCallbackUrl }),
  wallets,
  http: { corsOrigins: [TEST_ORIGIN], trustProxy: 'loopback' },
})
const keypair = Keypair.random()
const address = keypair.publicKey()

// Test-only route: the 409 mapping lives in the shared error handler, and no
// shipped route throws this yet, so there is nothing else to exercise it with.
app.post('/__smoke/idempotency-conflict', async () => {
  throw new IdempotencyConflictError('prov-smoke')
})

interface Response {
  status: number
  body: Record<string, unknown> | null
  headers: Record<string, string | string[] | number | undefined>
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
    headers: response.headers,
  }
}

function errorCode(body: Record<string, unknown> | null): unknown {
  const error = body?.error
  return typeof error === 'object' && error !== null ? (error as Record<string, unknown>).code : undefined
}

async function newChallenge(who = address) {
  const response = await call('POST', '/auth/nonce', { payload: { address: who } })
  assert(response.status === 200, `nonce failed: ${response.status} ${JSON.stringify(response.body)}`)
  return response.body as { nonce: string; message: string; expiresAt: string; domain: string }
}

async function signIn(who = address, signer = keypair) {
  const challenge = await newChallenge(who)
  const response = await call('POST', '/auth/verify', {
    payload: { address: who, nonce: challenge.nonce, signature: signMessage(signer, challenge.message) },
  })
  assert(response.status === 200, `verify failed: ${response.status} ${JSON.stringify(response.body)}`)
  return response.body as { token: string; sessionId: string; address: string; expiresAt: string }
}

try {
  await app.ready()

  await check('health reports the database is up', async () => {
    const response = await call('GET', '/health')
    assert(response.status === 200, `status ${response.status}`)
    return response.body
  })

  await check('preflight from an allowed origin is answered', async () => {
    const response = await call('OPTIONS', '/auth/nonce', {
      headers: {
        origin: TEST_ORIGIN,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'content-type',
      },
    })
    assert(response.status === 204, `preflight status ${response.status}`)
    assert(
      String(response.headers['access-control-allow-origin']) === TEST_ORIGIN,
      `allow-origin was ${String(response.headers['access-control-allow-origin'])}`,
    )
    return { status: response.status, allowOrigin: response.headers['access-control-allow-origin'] }
  })

  await check('preflight from an unlisted origin is not allowed', async () => {
    const response = await call('OPTIONS', '/auth/nonce', {
      headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' },
    })
    assert(
      response.headers['access-control-allow-origin'] === undefined,
      `unlisted origin was allowed: ${String(response.headers['access-control-allow-origin'])}`,
    )
    return { status: response.status, allowOrigin: null }
  })

  await check('a reused idempotency key is a 409, not a 500', async () => {
    const response = await call('POST', '/__smoke/idempotency-conflict', { payload: {} })
    assert(response.status === 409, `expected 409, got ${response.status}`)
    assert(
      errorCode(response.body) === 'IDEMPOTENCY_KEY_REUSED',
      `unexpected code ${String(errorCode(response.body))}`,
    )
    return { status: response.status, code: errorCode(response.body) }
  })

  await check('nonce is bound to the domain, address and an expiry', async () => {
    const challenge = await newChallenge()
    assert(challenge.message.includes(address), 'message does not name the address')
    assert(challenge.message.startsWith(`${config.domain} wants you to sign in`), 'domain missing from message')
    assert(challenge.message.includes(challenge.nonce), 'nonce missing from message')
    assert(new Date(challenge.expiresAt).getTime() > Date.now(), 'nonce already expired')
    return { domain: challenge.domain, expiresAt: challenge.expiresAt }
  })

  await check('malformed address is a 400, not a 500', async () => {
    const response = await call('POST', '/auth/nonce', { payload: { address: 'not-a-stellar-address' } })
    assert(response.status === 400, `expected 400, got ${response.status}`)
    assert(errorCode(response.body) === 'INVALID_ADDRESS', `unexpected code ${String(errorCode(response.body))}`)
    return { status: response.status, code: errorCode(response.body) }
  })

  await check('a challenge is bound to the network it was issued for', async () => {
    // The same key controls the same address on both chains, so the signature
    // alone cannot say which chain the user meant. The challenge has to.
    // A separate key keeps this check off the shared per-address rate budget.
    const crossChain = Keypair.random()
    const crossChainAddress = crossChain.publicKey()
    const challenge = await call('POST', '/auth/nonce', {
      payload: { address: crossChainAddress },
      headers: { 'x-aevum-network': 'mainnet' },
    })
    assert(challenge.status === 200, `nonce request failed: ${challenge.status}`)
    const body = challenge.body as { message?: string; network?: string }
    assert(body.network === 'mainnet', `nonce reported ${String(body.network)}`)
    assert(
      body.message?.includes('Network: Stellar Mainnet') === true,
      `challenge did not name the network: ${String(body.message)}`,
    )

    const wrongChain = await call('POST', '/auth/verify', {
      payload: {
        address: crossChainAddress,
        nonce: (challenge.body as { nonce: string }).nonce,
        signature: signMessage(crossChain, body.message ?? ''),
      },
      headers: { 'x-aevum-network': 'testnet' },
    })
    assert(wrongChain.status === 401, `mainnet challenge verified on testnet: ${wrongChain.status}`)

    // And it still works on the chain it was issued for.
    const rightChain = await call('POST', '/auth/verify', {
      payload: {
        address: crossChainAddress,
        nonce: (challenge.body as { nonce: string }).nonce,
        signature: signMessage(crossChain, body.message ?? ''),
      },
      headers: { 'x-aevum-network': 'mainnet' },
    })
    assert(rightChain.status === 200, `mainnet challenge failed on mainnet: ${rightChain.status}`)

    const me = await call('GET', '/me', { token: (rightChain.body as { token: string }).token })
    const session = (me.body as { session?: { network?: string } }).session
    assert(session?.network === 'mainnet', `session reported ${String(session?.network)}`)

    // A network we do not know is refused rather than defaulted.
    const refused = await call('POST', '/auth/verify', {
      payload: { address: crossChainAddress, nonce: 'irrelevant', signature: 'irrelevant' },
      headers: { 'x-aevum-network': 'sideways' },
    })
    assert(refused.status === 400, `an unknown network was accepted: ${refused.status}`)
    return { bound: true, sessionNetwork: session?.network }
  })

  await check('a signature from the wrong key is rejected', async () => {
    const challenge = await newChallenge()
    const attacker = Keypair.random()
    const response = await call('POST', '/auth/verify', {
      payload: { address, nonce: challenge.nonce, signature: signMessage(attacker, challenge.message) },
    })
    assert(response.status === 401, `expected 401, got ${response.status}`)
    assert(errorCode(response.body) === 'INVALID_SIGNATURE', `unexpected code ${String(errorCode(response.body))}`)

    // The failed attempt must not have burned the nonce, or anyone could lock
    // a user out by requesting a nonce for them and posting garbage.
    const retry = await call('POST', '/auth/verify', {
      payload: { address, nonce: challenge.nonce, signature: signMessage(keypair, challenge.message) },
    })
    assert(retry.status === 200, `nonce was burned by a failed attempt: ${retry.status}`)
    return { rejected: true, nonceSurvivedFailure: true }
  })

  const grant = await signIn()

  await check('verify returns a token that resolves to the caller', async () => {
    const response = await call('GET', '/me', { token: grant.token })
    assert(response.status === 200, `status ${response.status}`)
    assert(response.body?.address === address, 'wrong address on /me')
    const profile = response.body?.profile as Record<string, unknown> | null
    assert(profile !== null && profile.kind === 'human', 'profile was not created on first sign-in')
    return { address: response.body?.address, profile: profile?.kind }
  })

  await check('a nonce cannot be replayed', async () => {
    const challenge = await newChallenge()
    const signature = signMessage(keypair, challenge.message)
    const first = await call('POST', '/auth/verify', {
      payload: { address, nonce: challenge.nonce, signature },
    })
    const second = await call('POST', '/auth/verify', {
      payload: { address, nonce: challenge.nonce, signature },
    })
    assert(first.status === 200, `first attempt failed: ${first.status}`)
    assert(second.status === 401, `replay was accepted: ${second.status}`)
    assert(errorCode(second.body) === 'NONCE_NOT_FOUND', `unexpected code ${String(errorCode(second.body))}`)
    return { first: first.status, replay: second.status }
  })

  await check('requests without a usable token are refused', async () => {
    const missing = await call('GET', '/me')
    const garbage = await call('GET', '/me', { token: 'not.a.jwt' })
    assert(missing.status === 401, `missing token: ${missing.status}`)
    assert(errorCode(missing.body) === 'UNAUTHORIZED', `missing code ${String(errorCode(missing.body))}`)
    assert(garbage.status === 401, `garbage token: ${garbage.status}`)
    assert(errorCode(garbage.body) === 'TOKEN_INVALID', `garbage code ${String(errorCode(garbage.body))}`)
    return { missing: errorCode(missing.body), garbage: errorCode(garbage.body) }
  })

  await check('refresh issues a new token for the same session', async () => {
    const response = await call('POST', '/auth/refresh', { token: grant.token })
    assert(response.status === 200, `status ${response.status}`)
    assert(response.body?.sessionId === grant.sessionId, 'refresh changed the session id')
    const me = await call('GET', '/me', { token: response.body?.token as string })
    assert(me.status === 200, `refreshed token rejected: ${me.status}`)
    return { sessionId: response.body?.sessionId, newTokenWorks: true }
  })

  await check('an expired token is refused but can still be refreshed', async () => {
    const signer = createTokenSigner(config)
    const expired = await signer.sign(
      { address, sessionId: grant.sessionId, network: 'testnet' },
      -60,
    )

    const me = await call('GET', '/me', { token: expired })
    assert(me.status === 401, `expired token accepted: ${me.status}`)
    assert(errorCode(me.body) === 'TOKEN_EXPIRED', `unexpected code ${String(errorCode(me.body))}`)

    // The session is still live, so a client that was idle past the 15-minute
    // TTL recovers instead of being logged out.
    const refreshed = await call('POST', '/auth/refresh', { token: expired })
    assert(refreshed.status === 200, `refresh rejected the expired token: ${refreshed.status}`)
    return { me: errorCode(me.body), refresh: refreshed.status }
  })

  await check('logout revokes the session immediately', async () => {
    const fresh = await signIn()
    const logout = await call('POST', '/auth/logout', { token: fresh.token })
    assert(logout.status === 204, `logout status ${logout.status}`)
    const me = await call('GET', '/me', { token: fresh.token })
    assert(me.status === 401, `token still valid after logout: ${me.status}`)
    assert(errorCode(me.body) === 'SESSION_NOT_LIVE', `unexpected code ${String(errorCode(me.body))}`)
    return { logout: logout.status, after: errorCode(me.body) }
  })

  await check('an expired nonce is refused', async () => {
    const challenge = await newChallenge()
    await db.query(
      `UPDATE auth_nonces SET expires_at = now() - interval '1 second' WHERE address = $1 AND nonce = $2`,
      [address, challenge.nonce],
    )
    const response = await call('POST', '/auth/verify', {
      payload: { address, nonce: challenge.nonce, signature: signMessage(keypair, challenge.message) },
    })
    assert(response.status === 401, `expired nonce accepted: ${response.status}`)
    assert(errorCode(response.body) === 'NONCE_EXPIRED', `unexpected code ${String(errorCode(response.body))}`)
    return { code: errorCode(response.body) }
  })

  await check('an expired session stops working before the token does', async () => {
    const fresh = await signIn()
    await db.query(`UPDATE sessions SET expires_at = now() - interval '1 hour' WHERE id = $1`, [fresh.sessionId])
    const response = await call('GET', '/me', { token: fresh.token })
    assert(response.status === 401, `expired session accepted: ${response.status}`)
    assert(errorCode(response.body) === 'SESSION_NOT_LIVE', `unexpected code ${String(errorCode(response.body))}`)
    return { code: errorCode(response.body) }
  })

  await check('nonce requests are rate limited per address', async () => {
    const victim = Keypair.random().publicKey()
    const statuses: number[] = []
    let retryAfter: string | null = null
    try {
      for (let attempt = 0; attempt < 12; attempt += 1) {
        const response = await call('POST', '/auth/nonce', { payload: { address: victim } })
        statuses.push(response.status)
        if (response.status === 429) {
          const header = response.headers['retry-after']
          retryAfter = header === undefined ? null : String(Array.isArray(header) ? header[0] : header)
        }
      }
      assert(statuses.includes(429), `never rate limited: ${statuses.join(',')}`)
      // The client counts down from this instead of re-firing into the window.
      assert(
        retryAfter !== null && Number(retryAfter) > 0,
        `429 carried no usable Retry-After: ${String(retryAfter)}`,
      )
      return { statuses: statuses.join(','), retryAfter }
    } finally {
      await db.query('DELETE FROM auth_nonces WHERE address = $1', [victim])
    }
  })
} finally {
  await db.query('DELETE FROM sessions WHERE address = $1', [address])
  await db.query('DELETE FROM auth_nonces WHERE address = $1', [address])
  await db.query('DELETE FROM profiles WHERE address = $1', [address])
  await app.close()
  await db.close()
}

console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} check(s) failed`}`)
process.exit(failures === 0 ? 0 : 1)
