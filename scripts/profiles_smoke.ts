// Live profile checks: real routes, real sessions, real unique constraint.
// Run: node --env-file=.env scripts/profiles_smoke.ts
//
// Two throwaway keypairs. The second exists because "that name is taken" can
// only be proved by a different caller than the one holding the name.
import { Keypair } from '@stellar/stellar-sdk'
import { createAuthService, loadAuthConfig, signMessage } from '../src/auth/index.ts'
import { connect } from '../src/db/index.ts'
import { createIntegrations } from '../src/integrations/index.ts'
import { buildApp } from '../src/http/app.ts'
import { createProfileService } from '../src/profiles/service.ts'
import { createRampService, loadRampConfig } from '../src/ramp/index.ts'
import { createWalletService } from '../src/wallets/service.ts'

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
const app = buildApp({
  db,
  auth,
  profiles: createProfileService({ db }),
  ramp: createRampService({ db, gaian: createIntegrations().gaian, auth, kycCallbackUrl: loadRampConfig().kycCallbackUrl }),
  wallets: createWalletService({ db, fystack: createIntegrations().fystack }),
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

function errorDetails(body: Record<string, unknown> | null): unknown {
  const error = body?.error
  return typeof error === 'object' && error !== null ? (error as Record<string, unknown>).details : undefined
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

await app.ready()

const ownerA = Keypair.random()
const ownerB = Keypair.random()
const sessionA = await signIn(ownerA)
const sessionB = await signIn(ownerB)
const token = sessionA.token
const other = sessionB.token

// A name that cannot collide with a real user, unique to this run.
const name = `smoke_${Date.now().toString(36)}`.slice(0, 20)

try {
  await check('profile routes refuse an anonymous caller', async () => {
    const write = await call('PUT', '/profiles/me', { payload: { username: name } })
    const read = await call('GET', `/profiles/${name}`)
    assert(write.status === 401, `PUT gave ${write.status}`)
    assert(read.status === 401, `GET gave ${read.status}`)
    return { put: write.status, get: read.status }
  })

  await check('a new profile starts empty', async () => {
    const response = await call('PUT', '/profiles/me', { token, payload: {} })
    assert(response.status === 200, `expected 200, got ${response.status}`)
    const profile = response.body?.profile as Record<string, unknown>
    assert(profile.username === null, `username ${String(profile.username)}`)
    assert(profile.kind === 'human', `kind ${String(profile.kind)}`)
    return { username: profile.username, kind: profile.kind, avatarUrl: profile.avatarUrl }
  })

  await check('an uppercase name is folded, not rejected', async () => {
    const upper = name.toUpperCase()
    const response = await call('PUT', '/profiles/me', { token, payload: { username: upper } })
    assert(response.status === 200, `expected 200, got ${response.status}`)
    const profile = response.body?.profile as Record<string, unknown>
    assert(profile.username === name, `stored ${String(profile.username)}, expected ${name}`)
    return { sent: upper, stored: profile.username }
  })

  await check('a name is reachable by username, in any case', async () => {
    const lower = await call('GET', `/profiles/${name}`, { token: other })
    const upper = await call('GET', `/profiles/${name.toUpperCase()}`, { token: other })
    assert(lower.status === 200, `lower gave ${lower.status}`)
    assert(upper.status === 200, `upper gave ${upper.status}`)
    const profile = lower.body?.profile as Record<string, unknown>
    assert(profile.address === sessionA.address, `address ${String(profile.address)}`)
    return { address: profile.address, username: profile.username }
  })

  await check('an unknown username is a 404, not a 500', async () => {
    const statuses: number[] = []
    for (const candidate of ['nobody_here', 'ab', 'has space', 'a'.repeat(21), 'ünïcode']) {
      const response = await call('GET', `/profiles/${encodeURIComponent(candidate)}`, { token })
      assert(response.status === 404, `${candidate} gave ${response.status}`)
      assert(errorCode(response.body) === 'PROFILE_NOT_FOUND', `${candidate} code ${String(errorCode(response.body))}`)
      statuses.push(response.status)
    }
    return { statuses }
  })

  await check('a malformed username is refused with the field named', async () => {
    const rejected: unknown[] = []
    for (const candidate of ['ab', 'a'.repeat(21), 'has space', 'UPPER-ok?', 'emoji_🙂']) {
      const response = await call('PUT', '/profiles/me', { token, payload: { username: candidate } })
      assert(response.status === 400, `${candidate} gave ${response.status}`)
      assert(errorCode(response.body) === 'VALIDATION_FAILED', `${candidate} code ${String(errorCode(response.body))}`)
      rejected.push(candidate)
    }
    return { rejected }
  })

  await check('a reserved name is refused', async () => {
    const results: unknown[] = []
    for (const candidate of ['admin', 'support', 'aether', 'official']) {
      const response = await call('PUT', '/profiles/me', { token, payload: { username: candidate } })
      assert(response.status === 409, `${candidate} gave ${response.status}`)
      assert(errorCode(response.body) === 'USERNAME_UNAVAILABLE', `${candidate} code ${String(errorCode(response.body))}`)
      assert(
        (errorDetails(response.body) as { reason?: string })?.reason === 'reserved',
        `${candidate} reason ${JSON.stringify(errorDetails(response.body))}`,
      )
      results.push(candidate)
    }
    return { refused: results }
  })

  await check('another caller cannot take a claimed name', async () => {
    const response = await call('PUT', '/profiles/me', { token: other, payload: { username: name } })
    assert(response.status === 409, `expected 409, got ${response.status}`)
    assert(errorCode(response.body) === 'USERNAME_UNAVAILABLE', `code ${String(errorCode(response.body))}`)
    assert(
      (errorDetails(response.body) as { reason?: string })?.reason === 'taken',
      `reason ${JSON.stringify(errorDetails(response.body))}`,
    )
    return { status: response.status, details: errorDetails(response.body) }
  })

  await check('the failed claim left the other profile untouched', async () => {
    const response = await call('PUT', '/profiles/me', { token: other, payload: {} })
    const profile = response.body?.profile as Record<string, unknown>
    assert(profile.username === null, `username ${String(profile.username)}`)
    return { username: profile.username }
  })

  await check('re-saving your own name is not a conflict', async () => {
    const response = await call('PUT', '/profiles/me', { token, payload: { username: name } })
    assert(response.status === 200, `expected 200, got ${response.status}`)
    const profile = response.body?.profile as Record<string, unknown>
    assert(profile.username === name, `username ${String(profile.username)}`)
    return { username: profile.username }
  })

  await check('only https avatar urls are accepted', async () => {
    const rejected: unknown[] = []
    for (const candidate of [
      'http://cdn.example/a.png',
      'javascript:alert(1)',
      'data:image/png;base64,AAAA',
      'file:///etc/passwd',
      'not a url',
      `https://cdn.example/${'a'.repeat(600)}.png`,
    ]) {
      const response = await call('PUT', '/profiles/me', { token: other, payload: { avatarUrl: candidate } })
      assert(response.status === 400, `${candidate.slice(0, 24)} gave ${response.status}`)
      assert(
        (errorDetails(response.body) as { field?: string })?.field === 'avatarUrl',
        `${candidate.slice(0, 24)} field ${JSON.stringify(errorDetails(response.body))}`,
      )
      rejected.push(candidate.slice(0, 24))
    }
    return { rejected }
  })

  await check('an https avatar url is stored as sent', async () => {
    const url = 'https://cdn.example/avatars/smoke.png'
    const response = await call('PUT', '/profiles/me', { token: other, payload: { avatarUrl: url } })
    assert(response.status === 200, `expected 200, got ${response.status}`)
    const profile = response.body?.profile as Record<string, unknown>
    assert(profile.avatarUrl === url, `avatarUrl ${String(profile.avatarUrl)}`)
    return { avatarUrl: profile.avatarUrl }
  })

  await check('null clears a field, absence leaves it alone', async () => {
    const cleared = await call('PUT', '/profiles/me', { token: other, payload: { avatarUrl: null } })
    assert(cleared.status === 200, `clear gave ${cleared.status}`)
    const afterClear = cleared.body?.profile as Record<string, unknown>
    assert(afterClear.avatarUrl === null, `avatarUrl ${String(afterClear.avatarUrl)}`)
    assert(afterClear.username === null, 'username should still be unset')

    const renamed = await call('PUT', '/profiles/me', { token: other, payload: { username: `${name}_b`.slice(0, 20) } })
    assert(renamed.status === 200, `rename gave ${renamed.status}`)
    const kept = await call('PUT', '/profiles/me', { token: other, payload: { avatarUrl: 'https://cdn.example/b.png' } })
    const keptProfile = kept.body?.profile as Record<string, unknown>
    assert(keptProfile.username === `${name}_b`.slice(0, 20), `username lost: ${String(keptProfile.username)}`)
    return { cleared: afterClear.avatarUrl, keptUsername: keptProfile.username }
  })

  await check('releasing a name frees it for someone else', async () => {
    const released = await call('PUT', '/profiles/me', { token, payload: { username: null } })
    assert(released.status === 200, `release gave ${released.status}`)
    assert((released.body?.profile as Record<string, unknown>).username === null, 'name was not released')

    const gone = await call('GET', `/profiles/${name}`, { token })
    assert(gone.status === 404, `old name still resolves: ${gone.status}`)

    const claimed = await call('PUT', '/profiles/me', { token: other, payload: { username: name } })
    assert(claimed.status === 200, `claim gave ${claimed.status} ${JSON.stringify(claimed.body)}`)
    return { released: true, reclaimedBy: 'second caller' }
  })
} finally {
  for (const address of [sessionA.address, sessionB.address]) {
    await db.query('DELETE FROM sessions WHERE address = $1', [address])
    await db.query('DELETE FROM profiles WHERE address = $1', [address])
  }
  await db.query('DELETE FROM auth_nonces WHERE address = ANY($1::text[])', [
    [sessionA.address, sessionB.address],
  ])
  console.log('cleaned throwaway profiles')

  await app.close()
  await db.close()
}

console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
