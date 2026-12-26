/**
 * The chain side of cards: read what a smart account actually allows, and make
 * one transfer from it.
 *
 * Everything that decides a charge lives here, and none of it is our database.
 * The rule, its signers and the spending-limit policy are read back from the
 * contract before we call them "on chain" in the UI, because a limit that only
 * exists in Postgres is the thing this product is replacing.
 */
import { readFileSync } from 'node:fs'

import {
  Address,
  Asset,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk'

import { Ed25519Signer, KNOWN_AUTH_DIGEST_SCHEMES, signAuthEntryWithSigners } from 'smart-account-kit'

import { CardError } from './errors.ts'

export interface CardChainConfig {
  rpcUrl: string
  networkPassphrase: string
  accountWasmHash: string
  webauthnVerifier: string
  ed25519Verifier: string
  spendingLimitPolicy: string
  /** Pays the fee for headless charges. Never holds card money. */
  feeSecret: string
}

/** Ledgers in a day at the network's five-second close. */
export const LEDGERS_PER_DAY = 17_280

const KNOWN = {
  accountWasmHash: 'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1',
  webauthnVerifier: 'CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F',
  ed25519Verifier: 'CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4',
  spendingLimitPolicy: 'CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5',
}

/**
 * Card contracts are per-network, and the verifier addresses differ between
 * testnet and mainnet. Until a mainnet deployment is pinned, this returns null
 * and the card feature stays off rather than pointing at testnet contracts.
 */
export function loadCardChainConfig(env: NodeJS.ProcessEnv = process.env): CardChainConfig | null {
  const testnet = (env.STELLAR_NETWORK ?? 'testnet') === 'testnet'
  const feeSecret = env.CARD_FEE_SECRET ?? env.STELLAR_PAYER_SECRET ?? payerSecretFromDisk()
  if (!testnet || feeSecret === undefined || feeSecret === '') return null

  return {
    rpcUrl: env.STELLAR_RPC_URL ?? 'https://soroban-testnet.stellar.org',
    networkPassphrase: env.STELLAR_NETWORK_PASSPHRASE ?? Networks.TESTNET,
    accountWasmHash: env.CARD_ACCOUNT_WASM_HASH ?? KNOWN.accountWasmHash,
    webauthnVerifier: env.CARD_WEBAUTHN_VERIFIER ?? KNOWN.webauthnVerifier,
    ed25519Verifier: env.CARD_ED25519_VERIFIER ?? KNOWN.ed25519Verifier,
    spendingLimitPolicy: env.CARD_SPENDING_LIMIT_POLICY ?? KNOWN.spendingLimitPolicy,
    feeSecret,
  }
}

/**
 * The repo already keeps a funded testnet payer in a local file for the other
 * scripts; a card charge needs the same key to pay fees, so read it rather than
 * asking for the secret twice.
 */
function payerSecretFromDisk(): string | undefined {
  try {
    const path = new URL('../../secrets/stellar-payer.json', import.meta.url)
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { secret?: string }
    return parsed.secret
  } catch {
    return undefined
  }
}

export interface CardChain {
  config: CardChainConfig
  server: rpc.Server
}

export function createCardChain(config: CardChainConfig): CardChain {
  return { config, server: new rpc.Server(config.rpcUrl) }
}

/** The Stellar Asset Contract address for an asset, which is what a rule scopes to. */
export function assetContractOf(config: CardChainConfig, code: string, issuer: string | null): string {
  const asset = code === 'XLM' && issuer === null ? Asset.native() : new Asset(code, issuer ?? '')
  return asset.contractId(config.networkPassphrase)
}

/**
 * Read a contract function without writing anything. Simulation is the only
 * way to ask a Soroban contract a question, and it costs nothing.
 */
async function readOnly(chain: CardChain, contract: string, fn: string, args: xdr.ScVal[]): Promise<unknown> {
  const server = chain.server
  const payer = Keypair.fromSecret(chain.config.feeSecret)
  const account = new TransactionBuilder(await server.getAccount(payer.publicKey()), {
    fee: '100',
    networkPassphrase: chain.config.networkPassphrase,
  })
    .addOperation(
      Operation.invokeHostFunction({
        func: xdr.HostFunction.hostFunctionTypeInvokeContract(
          new xdr.InvokeContractArgs({
            contractAddress: new Address(contract).toScAddress(),
            functionName: fn,
            args,
          }),
        ),
        auth: [],
      }),
    )
    .setTimeout(30)
    .build()

  const sim = await server.simulateTransaction(account)
  if (rpc.Api.isSimulationError(sim)) throw new CardError('CHARGE_FAILED', `${contract}.${fn}: ${sim.error}`)
  if (!rpc.Api.isSimulationSuccess(sim) || sim.result === undefined) {
    throw new CardError('CHARGE_FAILED', `${contract}.${fn} returned nothing`)
  }
  return scValToNative(sim.result.retval)
}

export interface RuleSigner {
  verifier: string
  keyData: string
}

export interface OnChainRule {
  id: number
  name: string
  signers: RuleSigner[]
  policies: string[]
}

/**
 * What the account says its rule is, rather than what we recorded at issuance.
 * A rule can be removed by the passkey at any time, and the UI must show that.
 */
export async function readRule(chain: CardChain, smartAccount: string, ruleId: number): Promise<OnChainRule | null> {
  const raw = (await readOnly(chain, smartAccount, 'get_context_rule', [xdr.ScVal.scvU32(ruleId)]).catch(
    () => null,
  )) as Record<string, unknown> | null
  if (raw === null) return null

  // A contracttype enum arrives either as `{External: [verifier, key]}` or as
  // `["External", verifier, key]` depending on the decoder, so accept both.
  const signers: RuleSigner[] = []
  for (const entry of (raw.signers as unknown[] | undefined) ?? []) {
    const external =
      (entry as { External?: [string, Uint8Array] }).External ??
      (Array.isArray(entry) && entry[0] === 'External' ? (entry.slice(1) as [string, Uint8Array]) : undefined)
    if (external !== undefined) {
      signers.push({ verifier: String(external[0]), keyData: Buffer.from(external[1]).toString('hex') })
    }
  }

  return {
    id: Number(raw.id ?? ruleId),
    name: String(raw.name ?? ''),
    signers,
    policies: ((raw.policies as string[] | undefined) ?? []).map((policy) => String(policy)),
  }
}

export interface OnChainLimit {
  limit: bigint
  periodLedgers: number
}

export async function readLimit(
  chain: CardChain,
  policy: string,
  ruleId: number,
  smartAccount: string,
): Promise<OnChainLimit | null> {
  const raw = (await readOnly(chain, policy, 'get_spending_limit_data', [
    xdr.ScVal.scvU32(ruleId),
    new Address(smartAccount).toScVal(),
  ]).catch(() => null)) as Record<string, unknown> | null
  if (raw === null) return null

  const limit = raw.spending_limit ?? raw.limit
  return {
    limit: typeof limit === 'bigint' ? limit : BigInt(String(limit ?? '0')),
    periodLedgers: Number(raw.period_ledgers ?? 0),
  }
}

export async function balanceOf(chain: CardChain, assetContract: string, holder: string): Promise<bigint> {
  const raw = await readOnly(chain, assetContract, 'balance', [new Address(holder).toScVal()]).catch(() => 0n)
  return typeof raw === 'bigint' ? raw : BigInt(String(raw ?? '0'))
}

export interface ChargeResult {
  txHash: string
}

/**
 * One transfer out of the card, signed by the agent's own key.
 *
 * The agent key is the only signature here: no passkey, no browser, no service
 * secret that can move the money. If the policy says no, the contract refuses
 * during simulation, before a fee is spent, and that refusal is the answer.
 */
export async function spendFromCard(
  chain: CardChain,
  input: {
    smartAccount: string
    assetContract: string
    destination: string
    stroops: bigint
    agentSecret: string
    ruleId: number
  },
): Promise<ChargeResult> {
  const { config, server } = chain
  const agent = Keypair.fromSecret(input.agentSecret)
  const fee = Keypair.fromSecret(config.feeSecret)

  const func = xdr.HostFunction.hostFunctionTypeInvokeContract(
    new xdr.InvokeContractArgs({
      contractAddress: new Address(input.assetContract).toScAddress(),
      functionName: 'transfer',
      args: [
        new Address(input.smartAccount).toScVal(),
        new Address(input.destination).toScVal(),
        nativeToScVal(input.stroops, { type: 'i128' }),
      ],
    }),
  )

  const unsigned = new TransactionBuilder(await server.getAccount(fee.publicKey()), {
    fee: '2000000',
    networkPassphrase: config.networkPassphrase,
  })
    .addOperation(Operation.invokeHostFunction({ func }))
    .setTimeout(60)
    .build()

  // The first simulation is what hands us the auth entry to sign. It is not a
  // permission check: the policy runs when the signed entry is simulated again.
  const first = await server.simulateTransaction(unsigned)
  if (rpc.Api.isSimulationError(first)) throw refused(chain, first.error)

  // Signing an auth entry is exactly what the kit does in the browser, so the
  // same code path runs here with the agent's Ed25519 signer instead of a
  // passkey. One digest implementation, one place to be wrong.
  const expiration = (await server.getLatestLedger()).sequence + 100
  const signer = Ed25519Signer.fromSecret(input.agentSecret, config.ed25519Verifier)
  const auth = await Promise.all(
    (first.result?.auth ?? []).map(async (entry) => {
      const signed = (await signAuthEntryWithSigners(entry.toXdr('base64'), [signer], {
        networkPassphrase: config.networkPassphrase,
        authDigestScheme: digestScheme(config),
        contextRuleIds: [input.ruleId],
        expiration,
      })) as string | { toXdr: (format: string) => string }
      const base64 = typeof signed === 'string' ? signed : signed.toXdr('base64')
      return xdr.SorobanAuthorizationEntry.fromXdr(base64, 'base64')
    }),
  )

  const signed = new TransactionBuilder(await server.getAccount(fee.publicKey()), {
    fee: '2000000',
    networkPassphrase: config.networkPassphrase,
  })
    .addOperation(Operation.invokeHostFunction({ func, auth }))
    .setTimeout(60)
    .build()

  // Simulating the signed entry is where `__check_auth` runs, so this is where
  // the spending limit refuses, and it refuses without spending a fee.
  const second = await server.simulateTransaction(signed)
  if (rpc.Api.isSimulationError(second)) throw refused(chain, second.error)

  const prepared = rpc.assembleTransaction(signed, second).build()
  prepared.sign(fee)
  const sent = await server.sendTransaction(prepared)
  const settled = await server.pollTransaction(sent.hash, { attempts: 30 })
  if (settled.status !== 'SUCCESS') {
    throw new CardError('CHARGE_FAILED', `transaction ${settled.status.toLowerCase()}: ${sent.hash}`)
  }
  return { txHash: sent.hash }
}

/**
 * The account wasm decides how the auth digest is built. A hash we cannot map
 * is a deployment we do not know how to sign for, so it fails loudly instead of
 * guessing a scheme and producing a signature the contract will reject.
 */
function digestScheme(config: CardChainConfig) {
  const scheme = KNOWN_AUTH_DIGEST_SCHEMES[config.accountWasmHash]
  if (scheme === undefined) {
    throw new CardError('CHARGE_FAILED', `unsupported account wasm hash ${config.accountWasmHash}`)
  }
  return scheme
}

/**
 * A refusal during simulation has two shapes: the policy said no, or something
 * else broke. Only the first is a product answer, so it is classified rather
 * than flattened into 500.
 */
function refused(chain: CardChain, message: string): CardError {
  void chain
  const lower = message.toLowerCase()
  const overLimit =
    lower.includes('invalidaction') || lower.includes('spendinglimit') || lower.includes('limit exceeded')
  const unfunded = lower.includes('insufficient') || lower.includes('balance') || lower.includes('resulting balance')
  if (unfunded) return new CardError('CHARGE_INSUFFICIENT_FUNDS', 'the card does not hold enough')
  if (overLimit) {
    return new CardError('CHARGE_POLICY_REFUSED', 'the card’s spending limit refused this charge')
  }
  return new CardError('CHARGE_FAILED', message.slice(0, 300))
}
