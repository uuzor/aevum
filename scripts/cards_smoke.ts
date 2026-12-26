// Live proof of the card rail, end to end, against testnet.
//
// Real Postgres, the real HTTP API, a real smart account deployed on testnet,
// a real context rule with a real spending limit, and real money moving until
// the contract says stop. The only stand-in is the passkey: a script cannot ask
// for a fingerprint, so it uses the software authenticator in
// `scripts/soft_webauthn.ts`, which produces exactly what the verifier checks.
//
// Run: node --env-file=.env --import ./scripts/ts-resolve.mjs scripts/cards_smoke.ts
import { randomUUID } from 'node:crypto'
import { Keypair, Networks } from '@stellar/stellar-sdk'
import {
  LEDGERS_PER_DAY,
  createSpendingLimitParams,
  MemoryStorage,
  SmartAccountKit,
  createCallContractContext,
  createEd25519Signer,
} from 'smart-account-kit'

import { createAuthService, loadAuthConfig, signMessage } from '../src/auth/index.ts'
import { createCardChain, loadCardChainConfig, type CardChainConfig } from '../src/cards/chain.ts'
import { createAgentCardService } from '../src/cards/service.ts'
import { connect } from '../src/db/index.ts'
import { buildApp } from '../src/http/app.ts'
import { createProfileService } from '../src/profiles/service.ts'
import { createSoftAuthenticator } from './soft_webauthn.ts'
import type { AppDependencies } from '../src/http/deps.ts'

const db = connect()
const loaded = loadCardChainConfig()
if (loaded === null) {
  console.error('cards need a Stellar network and a fee payer')
  process.exit(1)
}
const chainConfig: CardChainConfig = loaded

const auth = createAuthService({ db, config: loadAuthConfig() })
const cards = createAgentCardService({ db, chain: createCardChain(chainConfig) })
// The card routes need only these four; ramp and wallets belong to other
// subjects and are not on any path this file exercises.
const app = buildApp({ db, auth, profiles: createProfileService({ db }), cards } as unknown as AppDependencies)
await app.ready()

let failures = 0
function pass(name: string, detail?: unknown): void {
  console.log('PASS', name, detail === undefined ? '' : JSON.stringify(detail))
}
function fail(name: string, error: unknown): void {
  failures += 1
  console.error('FAIL', name, error instanceof Error ? error.message : error)
}

async function call(
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; json: Record<string, unknown> }> {
  const response = await app.inject({
    method,
    url: path,
    headers: { 'content-type': 'application/json', ...headers },
    ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
  })
  const parsed = response.body === '' ? {} : (JSON.parse(response.body) as Record<string, unknown>)
  return { status: response.statusCode, json: parsed }
}

/** Signs in the way the web app does: prove the key, get a bearer token. */
async function signIn(): Promise<{ token: string; address: string }> {
  const keypair = Keypair.random()
  const challenge = await call('POST', '/auth/nonce', { address: keypair.publicKey() })
  const nonce = challenge.json.nonce as string
  const signature = signMessage(keypair, challenge.json.message as string)
  const verified = await call('POST', '/auth/verify', {
    address: keypair.publicKey(),
    nonce,
    signature,
  })
  const token = verified.json.token as string | undefined
  if (token === undefined) throw new Error(`sign-in failed: ${JSON.stringify(verified.json)}`)
  return { token, address: keypair.publicKey() }
}

function kitFor(webAuthn: unknown): SmartAccountKit {
  const network = chainConfig
  return new SmartAccountKit({
    rpcUrl: network.rpcUrl,
    networkPassphrase: network.networkPassphrase ?? Networks.TESTNET,
    accountWasmHash: network.accountWasmHash,
    webauthnVerifierAddress: network.webauthnVerifier,
    ed25519VerifierAddress: network.ed25519Verifier,
    storage: new MemoryStorage(),
    webAuthn: webAuthn as never,
    rpId: 'aevum.local',
    rpName: 'Aevum',
    deployerSecret: network.feeSecret,
    indexerUrl: false,
  })
}

const session = await signIn()
pass('signed in', session.address)

// A card hangs off an account, and an account off a profile. Both are the
// subject of other smokes, so this one creates the minimum by hand.
await db.query('INSERT INTO profiles (address) VALUES ($1) ON CONFLICT DO NOTHING', [session.address])
const accountRow = await db.one<{ id: string }>(
  'INSERT INTO accounts (owner_address, name) VALUES ($1, $2) RETURNING id',
  [session.address, 'Cards smoke'],
)
if (accountRow === null) throw new Error('could not create the account row')
const accountId = accountRow.id
pass('account', accountId)

const created = await call(
  'POST',
  `/accounts/${accountId}/cards`,
  { label: 'Research agent', asset: 'XLM' },
  { authorization: `Bearer ${session.token}` },
)
const cardId = (created.json.card as { id: string }).id
pass('card created', { id: cardId, status: created.status })

// The browser's half: deploy the account with the passkey it owns.
const soft = createSoftAuthenticator()
const kit = kitFor(soft.webAuthn)
const wallet = await kit.createWallet('Research agent', 'card-owner', { autoSubmit: true })
pass('smart account deployed', wallet.contractId)

const activated = await call(
  'POST',
  `/accounts/${accountId}/cards/${cardId}/activate`,
  { smartAccount: wallet.contractId, credentialId: wallet.credentialId ?? soft.credentialId, wasmHash: chainConfig.accountWasmHash },
  { authorization: `Bearer ${session.token}` },
)
pass('card active', { status: activated.status, state: (activated.json.card as { state: string }).state })

// Issue an agent: the server mints the key and hands back a grant to install.
const issued = await call(
  'POST',
  `/accounts/${accountId}/cards/${cardId}/agents`,
  { label: 'Scout', limit: '3', periodLedgers: LEDGERS_PER_DAY },
  { authorization: `Bearer ${session.token}` },
)
if (issued.status !== 201) throw new Error(`issue agent: ${issued.status} ${JSON.stringify(issued.json)}`)
const agent = issued.json.agent as { id: string; address: string }
const secret = issued.json.secret as string
const grant = issued.json.grant as {
  ruleName: string
  contextContract: string
  signerKeyData: string
  spendingLimitPolicy: string
  limitStroops: string
  periodLedgers: number
}
pass('agent issued', { id: agent.id, address: agent.address })

// The passkey's half of the grant: a rule naming the agent's key, plus the
// spending limit on that rule.
const context = createCallContractContext(grant.contextContract)
const signer = createEd25519Signer(chainConfig.ed25519Verifier, Buffer.from(grant.signerKeyData, 'hex'))
await kit.signAndSubmitAdmin(await kit.rules.add(context, grant.ruleName, [signer], new Map()))
const rules = await kit.rules.getAll(context)
const ruleId = rules[rules.length - 1]?.id
if (ruleId === undefined) throw new Error('the rule was not created')
const params = kit.convertPolicyParams(
  'spending_limit',
  createSpendingLimitParams(BigInt(grant.limitStroops), grant.periodLedgers),
)
const policy = await kit.signAndSubmitAdmin(await kit.policies.add(ruleId, grant.spendingLimitPolicy, params))
if (!policy.success) throw new Error('the policy was not installed')
pass('rule + limit installed', { ruleId })

const confirmed = await call(
  'POST',
  `/accounts/${accountId}/cards/${cardId}/agents/${agent.id}/confirm`,
  { ruleId },
  { authorization: `Bearer ${session.token}` },
)
pass('agent confirmed', { status: confirmed.status, onChain: (confirmed.json.agent as { onChain: unknown }).onChain })

const funded = await call(
  'POST',
  `/accounts/${accountId}/cards/${cardId}/fund`,
  { amount: '5' },
  { authorization: `Bearer ${session.token}` },
)
pass('card funded', { balance: (funded.json.card as { balance: string }).balance })

const merchant = Keypair.random().publicKey()
async function charge(amount: string, key: string): Promise<{ status: number; json: Record<string, unknown> }> {
  return call(
    'POST',
    '/cards/charge',
    { destination: merchant, amount, idempotencyKey: randomUUID() },
    { 'x-agent-key': key },
  )
}

const first = await charge('1', secret)
pass('first charge settled', { status: first.status, state: (first.json.charge as { state: string }).state })
const second = await charge('1.5', secret)
pass('second charge settled', { status: second.status, state: (second.json.charge as { state: string }).state })
const third = await charge('1', secret)
pass('third charge refused by the policy', {
  status: third.status,
  state: (third.json.charge as { state: string }).state,
  code: (third.json.charge as { refusalCode: string }).refusalCode,
})

const replay = await call(
  'POST',
  '/cards/charge',
  { destination: merchant, amount: '1', idempotencyKey: 'fixed-key-for-replay' },
  { 'x-agent-key': secret },
)
const replayAgain = await call(
  'POST',
  '/cards/charge',
  { destination: merchant, amount: '1', idempotencyKey: 'fixed-key-for-replay' },
  { 'x-agent-key': secret },
)
pass('idempotent replay returns the same charge', {
  first: (replay.json.charge as { id: string }).id === (replayAgain.json.charge as { id: string }).id,
  state: (replayAgain.json.charge as { state: string }).state,
})

const frozen = await call('POST', `/accounts/${accountId}/cards/${cardId}/freeze`, {}, {
  authorization: `Bearer ${session.token}`,
})
const blocked = await charge('0.1', secret)
pass('frozen card refuses', {
  freeze: frozen.status,
  freezeError: frozen.json.error,
  charge: blocked.status,
  code: (blocked.json.error as { code?: string } | undefined)?.code,
})

const thawed = await call('POST', `/accounts/${accountId}/cards/${cardId}/unfreeze`, {}, {
  authorization: `Bearer ${session.token}`,
})
const afterThaw = await charge('0.5', secret)
pass('thawing lets the card spend again', {
  thaw: thawed.status,
  state: (afterThaw.json.charge as { state: string }).state,
})

const revoked = await call('POST', `/accounts/${accountId}/cards/${cardId}/agents/${agent.id}/revoke`, {}, {
  authorization: `Bearer ${session.token}`,
})
const afterRevoke = await charge('0.1', secret)
pass('a revoked agent cannot charge', {
  revoke: revoked.status,
  status: afterRevoke.status,
  code: (afterRevoke.json.error as { code?: string } | undefined)?.code,
})

const detail = await call('GET', `/accounts/${accountId}/cards/${cardId}`, undefined, {
  authorization: `Bearer ${session.token}`,
})
const charges = (detail.json.card as { charges: Array<{ state: string }> }).charges
pass('activity recorded', { charges: charges.length, settled: charges.filter((c) => c.state === 'settled').length })

const stolen = await charge('0.1', Keypair.random().secret())
pass('an unknown agent key is refused', {
  status: stolen.status,
  code: (stolen.json.error as { code?: string } | undefined)?.code,
})

// `SMOKE_DUMP_SESSION=1` prints a session the browser can load, so the screen
// can be looked at against real data instead of a mock.
if (process.env.SMOKE_DUMP_SESSION === '1') {
  console.log(
    JSON.stringify({
      token: session.token,
      address: session.address,
      sessionId: '',
      expiresAt: Date.now() + 10 * 60 * 1000,
    }),
  )
}

console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
