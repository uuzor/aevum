/**
 * Slice 1: prove the card on chain before building a page around it.
 *
 * Deploy a smart account whose owner is a passkey (software here), give an
 * Ed25519 agent key the right to move one asset through a context rule with a
 * spending limit, fund it, then spend until the chain says no — so the refusal
 * comes from the policy, not from our bookkeeping.
 *
 *   node --env-file=../.env --import ../scripts/ts-resolve.mjs scripts/smart_card_spike.ts deploy
 *   ... fund 1 | spend 0.2 4
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import {
  Address,
  Asset,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  xdr,
} from '@stellar/stellar-sdk'
import {
  Ed25519Signer,
  KNOWN_AUTH_DIGEST_SCHEMES,
  LEDGERS_PER_DAY,
  MemoryStorage,
  SmartAccountKit,
  buildDirectTokenTransfer,
  createCallContractContext,
  createEd25519Signer,
  createSpendingLimitParams,
  signAuthEntryWithSigners,
} from 'smart-account-kit'
import { createSoftAuthenticator, type P256Jwk } from './soft_webauthn.ts'

const RPC_URL = process.env.STELLAR_RPC_URL ?? 'https://soroban-testnet.stellar.org'
const PASSPHRASE = process.env.STELLAR_NETWORK_PASSPHRASE ?? Networks.TESTNET
const RP_ID = 'aevum.local'

/** stellar-accounts v0.8.0, with the verifiers every testnet wallet keeps. */
const CONTRACTS = {
  accountWasmHash: 'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1',
  webauthnVerifier: 'CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F',
  ed25519Verifier: 'CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4',
  spendingLimitPolicy: 'CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5',
}

const STATE_FILE = new URL('./.smart-card-state.json', import.meta.url)

/** A hash the kit does not know is a deployment nobody can sign for, so say so. */
function digestScheme() {
  const scheme = KNOWN_AUTH_DIGEST_SCHEMES[CONTRACTS.accountWasmHash]
  if (scheme === undefined) throw new Error(`unknown account wasm hash ${CONTRACTS.accountWasmHash}`)
  return scheme
}
const XLM = 10_000_000

interface State {
  contractId: string
  credentialId: string
  passkeyJwk: P256Jwk
  agentSecret: string
  agentPublicKey: string
  ruleId: number
}

const server = new rpc.Server(RPC_URL)

function payer(): Keypair {
  const stored = JSON.parse(
    readFileSync(new URL('../../secrets/stellar-payer.json', import.meta.url), 'utf8'),
  ) as { secret: string }
  return Keypair.fromSecret(stored.secret)
}

function load(): State | null {
  return existsSync(STATE_FILE) ? (JSON.parse(readFileSync(STATE_FILE, 'utf8')) as State) : null
}

function save(state: State): void {
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2))
}

function kitFor(jwk: P256Jwk): SmartAccountKit {
  const soft = createSoftAuthenticator(jwk)
  const kit = new SmartAccountKit({
    rpcUrl: RPC_URL,
    networkPassphrase: PASSPHRASE,
    accountWasmHash: CONTRACTS.accountWasmHash,
    webauthnVerifierAddress: CONTRACTS.webauthnVerifier,
    ed25519VerifierAddress: CONTRACTS.ed25519Verifier,
    storage: new MemoryStorage(),
    webAuthn: soft.webAuthn as never,
    rpId: RP_ID,
    rpName: 'Aevum',
    deployerSecret: payer().secret(),
    indexerUrl: false,
  })
  return kit
}

async function setup(): Promise<void> {
  if (load() !== null) {
    console.log('already set up:', load()!.contractId)
    return
  }

  const soft = createSoftAuthenticator()
  const kit = kitFor(soft.jwk)
  const { contractId, credentialId } = await kit.createWallet('Aevum Card', 'card-owner', { autoSubmit: true })
  console.log('smart account:', contractId)

  // Everything below happens in the same session on purpose: a reconnect would
  // need the indexer to vouch for the wallet's birth, and a script can simply
  // not close the door it came through.
  const agent = Keypair.random()
  const signer = createEd25519Signer(CONTRACTS.ed25519Verifier, agent.rawPublicKey())
  const sac = Asset.native().contractId(PASSPHRASE)
  const context = createCallContractContext(sac)

  const added = await kit.rules.add(context, 'card agent', [signer], new Map())
  const addedResult = await kit.signAndSubmitAdmin(added)
  const dbg = (addedResult as { error?: Record<string, unknown> }).error
  console.log('debug: add result', addedResult.success, dbg?.message)
  console.log('debug: err keys', dbg === undefined ? '' : Object.getOwnPropertyNames(dbg).join(','))
  console.log('debug: err ctx', JSON.stringify(dbg?.context)?.slice(0, 900))
  const sim = (added as unknown as { simulation?: { error?: unknown; events?: unknown[] } }).simulation
  const evs = (sim?.events ?? []) as Array<{ in_successful_contract_call: boolean; event: { contract_id: string | null; body: { v0: { topics: unknown[]; data: unknown } } } }>
  for (const e of evs) {
    const t = JSON.stringify(e.event.body.v0.topics)
    const d = JSON.stringify(e.event.body.v0.data)
    console.log('ev', e.in_successful_contract_call ? 'ok ' : 'ERR', (e.event.contract_id ?? '-').slice(0, 6), t.slice(0, 120), '=>', d.slice(0, 400))
  }
  const count = await kit.rules.count()
  const all = await kit.rules.list()
  console.log('debug: count', count, 'list', JSON.stringify(all.map((r) => ({ id: r.id, name: r.name, ctx: r.context_type }))).slice(0, 600))
  const rules = await kit.rules.getAll(context)
  const rule = rules[rules.length - 1]
  if (rule === undefined) throw new Error('rule was not created')
  const ruleId = rule.id

  const params = kit.convertPolicyParams(
    'spending_limit',
    createSpendingLimitParams(BigInt(5 * XLM), LEDGERS_PER_DAY),
  )
  await kit.signAndSubmitAdmin(await kit.policies.add(ruleId, CONTRACTS.spendingLimitPolicy, params))

  save({
    contractId,
    credentialId: credentialId ?? soft.credentialId,
    passkeyJwk: soft.jwk,
    agentSecret: agent.secret(),
    agentPublicKey: agent.publicKey(),
    ruleId,
  })
  console.log('rule', ruleId, '· agent', agent.publicKey(), '· limit 5 XLM/day')
}

async function fund(amount: string): Promise<void> {
  const state = load()
  if (state === null) throw new Error('deploy first')

  const source = payer()
  const sac = Asset.native().contractId(PASSPHRASE)
  const account = await server.getAccount(source.publicKey())

  const func = xdr.HostFunction.hostFunctionTypeInvokeContract(
    new xdr.InvokeContractArgs({
      contractAddress: new Address(sac).toScAddress(),
      functionName: 'transfer',
      args: [
        new Address(source.publicKey()).toScVal(),
        new Address(state.contractId).toScVal(),
        nativeToScVal(BigInt(Math.round(Number(amount) * XLM)), { type: 'i128' }),
      ],
    }),
  )

  const tx = new TransactionBuilder(account, { fee: '2000000', networkPassphrase: PASSPHRASE })
    .addOperation(Operation.invokeHostFunction({ func }))
    .setTimeout(60)
    .build()

  const prepared = await server.prepareTransaction(tx)
  prepared.sign(source)
  const sent = await server.sendTransaction(prepared)
  const final = await server.pollTransaction(sent.hash, { attempts: 30 })
  if (final.status !== 'SUCCESS') throw new Error(`fund failed: ${final.status}`)
  console.log('funded', amount, 'XLM → card · tx', sent.hash)
}

async function spend(amount: string, times: number): Promise<void> {
  const state = load()
  if (state === null || state.agentSecret === '') throw new Error('run agent first')

  const fee = payer()
  const signer = Ed25519Signer.fromSecret(state.agentSecret, CONTRACTS.ed25519Verifier)
  const sac = Asset.native().contractId(PASSPHRASE)
  const raw = BigInt(Math.round(Number(amount) * XLM))

  for (let i = 1; i <= times; i += 1) {
    try {
      const assembled = await buildDirectTokenTransfer(
        { rpc: server, networkPassphrase: PASSPHRASE, timeoutInSeconds: 60 },
        sac,
        state.contractId,
        fee.publicKey(),
        raw,
      )

      const built = assembled.built
      const sim = assembled.simulation
      if (built === undefined || sim === undefined || 'error' in sim) throw new Error('simulation did not produce a call')

      const op = built.operations[0]
      if (op === undefined || op.type !== 'invokeHostFunction') throw new Error('not an invoke')

      const expiration = (await server.getLatestLedger()).sequence + 100
      // Cross the kit's boundary as base64, which is the one shape both copies agree on.
      const auth = await Promise.all(
        (sim.result?.auth ?? []).map(async (entry) => {
          const signed = (await signAuthEntryWithSigners(entry.toXdr('base64'), [signer], {
            networkPassphrase: PASSPHRASE,
            authDigestScheme: digestScheme(),
            contextRuleIds: [state.ruleId],
            expiration,
          })) as string | { toXdr: (format: string) => string }
          const base64 = typeof signed === 'string' ? signed : signed.toXdr('base64')
          return xdr.SorobanAuthorizationEntry.fromXdr(base64, 'base64')
        }),
      )

      // Assemble from our own SDK so the envelope classes never cross copies.
      const inner = new TransactionBuilder(await server.getAccount(fee.publicKey()), {
        fee: '2000000',
        networkPassphrase: PASSPHRASE,
      })
        .addOperation(Operation.invokeHostFunction({ func: op.func, auth }))
        .setTimeout(60)
        .build()

      // Re-simulate with the signature in place: `__check_auth` reads the rule and
      // the policy, and those keys are only in the footprint once the entry is
      // the one that will actually be submitted.
      const resim = await server.simulateTransaction(inner)
      if (rpc.Api.isSimulationError(resim)) throw new Error(resim.error)
      const prepared = rpc.assembleTransaction(inner, resim).build()
      prepared.sign(fee)
      const sent = await server.sendTransaction(prepared)
      const settled = await server.pollTransaction(sent.hash, { attempts: 30 })
      if (settled.status !== 'SUCCESS') {
        const detail = await server.getTransaction(sent.hash).catch(() => null)
        console.log('debug: send', JSON.stringify(sent).slice(0, 400))
        console.log('debug: get ', JSON.stringify(detail).slice(0, 900))
        throw new Error(`tx ${settled.status}`)
      }
      console.log(`charge ${i}: settled`, sent.hash)
    } catch (error) {
      console.log(`charge ${i}: refused —`, (error as Error).message.slice(0, 200))
    }
  }
}

const [step, a, b] = process.argv.slice(2)
if (step === 'deploy') await setup()
else if (step === 'fund') await fund(a ?? '1')
else if (step === 'spend') await spend(a ?? '0.2', Number(b ?? '1'))
else console.log('usage: deploy | fund <xlm> | spend <xlm> <times>')
