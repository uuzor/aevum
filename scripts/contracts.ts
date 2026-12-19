// Deploys the Aevum batch-pay contract to testnet and proves it live.
//
//   npm run contracts:deploy    upload the wasm, create the contract, print its id
//   npm run contracts:smoke     pay three recipients through it, on testnet
//
// Batch pay is the merchant and API path: one signature, one fee, all or
// nothing, with the fee taken from the same total. A user sending to a few
// friends does not need it — a classic transaction carries N payment operations
// for less money and shows up in the activity feed. Contracts.md says when each
// is the right tool.
//
// Run: node --env-file-if-exists=.env --import ./scripts/ts-resolve.mjs scripts/contracts.ts deploy
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import {
  Address,
  Asset,
  Keypair,
  Networks,
  Operation,
  rpc,
  scValToNative,
  TransactionBuilder,
  xdr,
  nativeToScVal,
} from '@stellar/stellar-sdk'

const RPC_URL = process.env.SOROBAN_RPC_URL?.trim() || 'https://soroban-testnet.stellar.org'
const PASSPHRASE = Networks.TESTNET
const WASM_DIR = 'contracts/target/wasm32v1-none/release'
const FEE_BPS = Number(process.env.AEVUM_FEE_BPS?.trim() ?? '30')
const MAX_FEE_BPS = Number(process.env.AEVUM_MAX_FEE_BPS?.trim() ?? '200')

const server = new rpc.Server(RPC_URL, { allowHttp: RPC_URL.startsWith('http://') })

function payer(): Keypair {
  if (!existsSync('secrets/stellar-payer.json')) {
    throw new Error('run `npm run stellar:payer` first: no payer key to deploy from')
  }
  const stored = JSON.parse(readFileSync('secrets/stellar-payer.json', 'utf8')) as { secret: string }
  return Keypair.fromSecret(stored.secret)
}

async function submit(
  operation: xdr.Operation,
  signer: Keypair,
): Promise<rpc.Api.GetTransactionResponse> {
  const account = await server.getAccount(signer.publicKey())
  let tx = new TransactionBuilder(account, { fee: '1000000', networkPassphrase: PASSPHRASE })
    .addOperation(operation)
    .setTimeout(60)
    .build()
  tx = await server.prepareTransaction(tx)
  tx.sign(signer)

  const sent = await server.sendTransaction(tx)
  if (sent.status === 'ERROR') {
    throw new Error(`submit rejected: ${JSON.stringify(sent.errorResult)}`)
  }

  for (let attempt = 0; attempt < 30; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1000))
    const result = await server.getTransaction(sent.hash)
    if (result.status !== 'NOT_FOUND') return result
  }
  throw new Error(`transaction ${sent.hash} never landed`)
}

async function upload(wasmPath: string, signer: Keypair): Promise<Buffer> {
  const wasm = readFileSync(wasmPath)
  const result = await submit(Operation.uploadContractWasm({ wasm }), signer)
  if (result.status !== 'SUCCESS') throw new Error(`upload failed for ${wasmPath}`)
  const hash = createHash('sha256').update(wasm).digest()
  console.log(
    `  wasm ${wasmPath.split('/').pop()} ${hash.toString('hex').slice(0, 16)}… (${wasm.length} bytes)`,
  )
  return hash
}

async function create(
  wasmHash: Buffer,
  args: xdr.ScVal[],
  signer: Keypair,
  label: string,
): Promise<string> {
  const result = await submit(
    Operation.createCustomContract({
      address: new Address(signer.publicKey()),
      wasmHash,
      constructorArgs: args,
    }),
    signer,
  )
  if (result.status !== 'SUCCESS' || result.returnValue === undefined) {
    throw new Error(`${label} deploy failed`)
  }
  return Address.fromScVal(result.returnValue).toString()
}

/// A `#[contracttype]` struct is a map with symbol keys, sorted canonically.
function struct(entries: Array<[string, xdr.ScVal]>): xdr.ScVal {
  return xdr.ScVal.scvMap(
    [...entries]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, val]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val })),
  )
}

function contractId(): string {
  const value = process.env.AEVUM_BATCH_PAY?.trim() ?? ''
  if (!/^C[A-Z2-7]{55}$/.test(value)) {
    throw new Error('set AEVUM_BATCH_PAY (C…) — printed by `npm run contracts:deploy`')
  }
  return value
}

async function invoke(contract: string, fn: string, args: xdr.ScVal[], signer: Keypair) {
  const result = await submit(
    Operation.invokeContractFunction({ contract, function: fn, args }),
    signer,
  )
  if (result.status !== 'SUCCESS') {
    throw new Error(`${fn} failed: ${JSON.stringify(result.status)}`)
  }
  return result.returnValue
}

async function deploy(): Promise<void> {
  const signer = payer()
  const admin = signer.publicKey()
  console.log(`deploying from ${admin} on ${RPC_URL}`)

  const hash = await upload(`${WASM_DIR}/batch_pay.wasm`, signer)
  const batchPay = await create(
    hash,
    [
      nativeToScVal(admin, { type: 'address' }),
      nativeToScVal(admin, { type: 'address' }),
      nativeToScVal(FEE_BPS, { type: 'u32' }),
      nativeToScVal(MAX_FEE_BPS, { type: 'u32' }),
    ],
    signer,
    'batch-pay',
  )
  console.log(`batch-pay   ${batchPay}  (${FEE_BPS} bps, cap ${MAX_FEE_BPS} bps, fees to ${admin})`)

  console.log('\nAdd these to .env:\n')
  console.log(`AEVUM_BATCH_PAY=${batchPay}`)
}

// Circle's testnet USDC, by issuer. The contract id is derived, not hardcoded:
// a mistyped SAC id is a batch paying the wrong token.
function usdc(): Address {
  const configured = process.env.AEVUM_ASSET?.trim()
  if (configured) return new Address(configured)
  const asset = new Asset('USDC', 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5')
  return new Address(asset.contractId(PASSPHRASE))
}

/// A fresh account needs XLM and a USDC trustline before the contract can pay it.
async function openAccount(account: Keypair, asset: Address): Promise<void> {
  const funded = await fetch(`https://friendbot.stellar.org?addr=${account.publicKey()}`)
  if (!funded.ok && funded.status !== 400) throw new Error(`friendbot said ${funded.status}`)
  await submit(
    Operation.invokeContractFunction({
      contract: asset.toString(),
      function: 'trust',
      args: [nativeToScVal(account.publicKey(), { type: 'address' })],
    }),
    account,
  )
}

async function smoke(): Promise<void> {
  const signer = payer()
  const asset = usdc()
  const batchPay = contractId()

  const read = async (fn: string, args: xdr.ScVal[] = []) => {
    const tx = new TransactionBuilder(await server.getAccount(signer.publicKey()), {
      fee: '1000000',
      networkPassphrase: PASSPHRASE,
    })
      .addOperation(Operation.invokeContractFunction({ contract: batchPay, function: fn, args }))
      .setTimeout(60)
      .build()
    const sim = await server.simulateTransaction(tx)
    if (rpc.Api.isSimulationError(sim)) throw new Error(`${fn}: ${sim.error}`)
    return sim.result?.retval ? scValToNative(sim.result.retval) : undefined
  }

  console.log(`batch-pay   ${batchPay}`)
  console.log(`  fee_bps ${await read('fee_bps')}  cap ${await read('max_fee_bps')}`)

  const recipients = [Keypair.random(), Keypair.random(), Keypair.random()]
  for (const recipient of recipients) await openAccount(recipient, asset)

  const amounts = [1_000_000n, 2_500_000n, 4_000_000n]
  const payments = recipients.map((keypair, i) =>
    struct([
      ['amount', nativeToScVal(amounts[i], { type: 'i128' })],
      ['to', nativeToScVal(keypair.publicKey(), { type: 'address' })],
    ]),
  )

  const fee = await invoke(
    batchPay,
    'pay',
    [
      nativeToScVal(signer.publicKey(), { type: 'address' }),
      nativeToScVal(asset, { type: 'address' }),
      xdr.ScVal.scvVec(payments),
    ],
    signer,
  )
  const total = amounts.reduce((left, right) => left + right, 0n)
  console.log(`  paid 3 recipients ${total} stroops, fee ${fee ? scValToNative(fee) : '—'}`)
}

const command = process.argv[2] ?? 'deploy'
if (command === 'deploy') await deploy()
else if (command === 'smoke') await smoke()
else throw new Error(`unknown command ${command}: use deploy or smoke`)
