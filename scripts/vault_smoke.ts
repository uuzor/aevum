// Runs the vault and the Blend adapter against the live testnet pool, with no
// mocks anywhere in the path.
//
//   npm run vault:smoke
//
// It deploys `blend-adapter` pointed at Blend's testnet pool, deploys the vault
// with that adapter as its only venue, then deposits real XLM, rebalances it into
// the pool, reads the position back through the adapter and the vault, and
// withdraws it again. Every number printed is read from the chain.
//
// XLM is the test asset because it is the one asset a testnet key can hold
// without a faucet, and Blend's testnet pool has a real XLM reserve.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import {
  Address,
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

// Blend testnet, from blend-capital/blend-utils testnet.contracts.json.
const POOL = 'CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF'
const XLM = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'

const STROOPS = 10_000_000n
const server = new rpc.Server(RPC_URL)

function payer(): Keypair {
  if (!existsSync('secrets/stellar-payer.json')) {
    throw new Error('run `npm run stellar:payer` first: no payer key to deploy from')
  }
  const stored = JSON.parse(readFileSync('secrets/stellar-payer.json', 'utf8')) as { secret: string }
  return Keypair.fromSecret(stored.secret)
}

async function submit(operation: xdr.Operation, signer: Keypair) {
  const account = await server.getAccount(signer.publicKey())
  let tx = new TransactionBuilder(account, { fee: '2000000', networkPassphrase: PASSPHRASE })
    .addOperation(operation)
    .setTimeout(90)
    .build()
  tx = await server.prepareTransaction(tx)
  tx.sign(signer)
  const sent = await server.sendTransaction(tx)
  if (sent.status === 'ERROR') throw new Error(`rejected: ${JSON.stringify(sent.errorResult)}`)
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1000))
    const result = await server.getTransaction(sent.hash)
    if (result.status !== 'NOT_FOUND') return result
  }
  throw new Error(`transaction ${sent.hash} never landed`)
}

async function upload(wasmPath: string, signer: Keypair): Promise<Buffer> {
  const wasm = readFileSync(wasmPath)
  const result = await submit(Operation.uploadContractWasm({ wasm }), signer)
  if (result.status !== 'SUCCESS') throw new Error(`upload failed: ${wasmPath}`)
  console.log(`  wasm ${wasmPath.split('/').pop()} (${wasm.length} bytes)`)
  return createHash('sha256').update(wasm).digest()
}

/// Deploy, then call `initialize`. These contracts have no `__constructor`, so
/// passing constructor args here would be an invalid invocation.
async function deploy(
  wasmHash: Buffer,
  initArgs: xdr.ScVal[],
  signer: Keypair,
  label: string,
) {
  const result = await submit(
    Operation.createCustomContract({
      address: new Address(signer.publicKey()),
      wasmHash,
      constructorArgs: [],
    }),
    signer,
  )
  if (result.status !== 'SUCCESS' || result.returnValue === undefined) {
    throw new Error(`${label} deploy failed`)
  }
  const id = Address.fromScVal(result.returnValue).toString()
  await invoke(id, 'initialize', initArgs, signer)
  console.log(`  ${label.padEnd(14)} ${id}`)
  return id
}

/// A `#[contracttype]` struct is a map with symbol keys, sorted canonically.
function struct(entries: Array<[string, xdr.ScVal]>): xdr.ScVal {
  return xdr.ScVal.scvMap(
    [...entries]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, val]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val })),
  )
}

/// Submit an invoke, retrying once if the ledger rejects it.
///
/// Testnet occasionally rejects the first submission of a freshly deployed
/// contract with no diagnostic events at all — the footprint was simulated
/// against a ledger the validator had not applied yet. A Soroban transaction is
/// atomic, so a failed attempt left nothing behind and retrying cannot apply
/// anything twice.
async function invoke(contract: string, fn: string, args: xdr.ScVal[], signer: Keypair) {
  let last = ''
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 3000))
    const result = await submit(
      Operation.invokeContractFunction({ contract, function: fn, args }),
      signer,
    )
    if (result.status === 'SUCCESS') {
      return result.returnValue === undefined ? undefined : scValToNative(result.returnValue)
    }
    if (result.status === 'FAILED') last = diagnose(result)
  }
  throw new Error(`${fn} failed: ${last}`)
}

/// Pull the contract error out of a failed transaction's diagnostic events. The
/// meta is XDR, so it has to be walked; `scValToNative` renders the error enum.
function diagnose(result: rpc.Api.GetFailedTransactionResponse): string {
  try {
    const arm = xdr.TransactionMeta.fromXDR(result.resultMetaXdr.toXDR('base64'), 'base64')
      .value as unknown as { diagnosticEvents?: unknown[] }
    const events = arm.diagnosticEvents ?? []
    if (events.length === 0) return 'rejected with no diagnostic events (footprint race)'
    const found: string[] = []
    for (const raw of events) {
      const event = raw as {
        body?: { value?: { topics?: unknown; data?: unknown } }
      }
      const body = event.body?.value
      if (!body) continue
      const topics = (typeof body.topics === 'function' ? body.topics() : body.topics) as Array<{
        switch: () => { name: string }
        sym?: () => { toString: () => string }
      }>
      if (!Array.isArray(topics) || topics.length === 0) continue
      const first = topics[0]
      if (first?.switch().name !== 'scvSymbol') continue
      if (first.sym?.().toString() !== 'error') continue
      const data = (typeof body.data === 'function' ? body.data() : body.data) as unknown
      try {
        found.push(JSON.stringify(scValToNative(data as never)))
      } catch {
        found.push('error')
      }
    }
    return found.length > 0 ? found.join(' ') : 'rejected without a contract error'
  } catch (error) {
    return `failed (${error instanceof Error ? error.message : 'unknown'})`
  }
}

/// Read-only call: simulate, never submit.
async function read(contract: string, fn: string, args: xdr.ScVal[], signer: Keypair) {
  const account = await server.getAccount(signer.publicKey())
  const tx = new TransactionBuilder(account, { fee: '1000000', networkPassphrase: PASSPHRASE })
    .addOperation(Operation.invokeContractFunction({ contract, function: fn, args }))
    .setTimeout(30)
    .build()
  const sim = await server.simulateTransaction(tx)
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(`${fn} simulation failed: ${String(sim.error).replace(/\s+/g, ' ').slice(0, 160)}`)
  }
  return scValToNative(sim.result!.retval)
}

const xlm = (stroops: bigint | number) => (Number(stroops) / Number(STROOPS)).toFixed(7)

async function main() {
  const signer = payer()
  const admin = signer.publicKey()
  console.log(`\nAevum vault · live testnet · ${RPC_URL}`)
  console.log(`payer ${admin}\n`)

  const balance = await read(XLM, 'balance', [nativeToScVal(admin, { type: 'address' })], signer)
  console.log(`payer XLM ${xlm(balance)}\n`)

  console.log('deploying')
  const adapterHash = await upload(`${WASM_DIR}/blend_adapter.wasm`, signer)
  const vaultHash = await upload(`${WASM_DIR}/vault.wasm`, signer)

  const adapter = await deploy(
    adapterHash,
    [
      nativeToScVal(POOL, { type: 'address' }),
      nativeToScVal(XLM, { type: 'address' }),
      nativeToScVal(5_000, { type: 'u32' }), // may hold up to 50% of the pool's free liquidity
    ],
    signer,
    'blend-adapter',
  )

  const policy = struct([
    ['max_per_venue_bps', nativeToScVal(6_000, { type: 'u32' })],
    ['buffer_bps', nativeToScVal(2_000, { type: 'u32' })],
    // Testnet's pool has no borrowers, so its APR is the base rate. The floor
    // exists to stop a vault funding a dead venue; here it would only stop the
    // smoke test, so it is zero and the report says so.
    ['min_apy_bps', nativeToScVal(0, { type: 'u32' })],
    ['mgmt_bps', nativeToScVal(0, { type: 'u32' })],
    ['perf_bps', nativeToScVal(0, { type: 'u32' })],
    ['venues', xdr.ScVal.scvVec([nativeToScVal(adapter, { type: 'address' })])],
  ])
  const vault = await deploy(
    vaultHash,
    [
      nativeToScVal(admin, { type: 'address' }),
      nativeToScVal(admin, { type: 'address' }),
      nativeToScVal(XLM, { type: 'address' }),
      policy,
    ],
    signer,
    'vault',
  )

  console.log('\nvenue, before any money')
  const [bRate, bSupply, dSupply, util] = (await read(
    adapter,
    'reserve_snapshot',
    [],
    signer,
  )) as [bigint, bigint, bigint, bigint]
  const apr = (await read(adapter, 'supply_apr', [], signer)) as number
  const capacity = (await read(adapter, 'capacity', [], signer)) as bigint
  console.log(`  b_rate        ${bRate}`)
  console.log(`  supplied      ${xlm(bSupply)} XLM`)
  console.log(`  borrowed      ${xlm(dSupply)} XLM`)
  console.log(`  utilisation   ${(Number(util) / 1e5).toFixed(2)}%`)
  console.log(`  supply apr    ${(apr / 1e5).toFixed(4)}%`)
  console.log(`  capacity      ${xlm(capacity)} XLM (50% of free liquidity)`)

  const deposit = 100n * STROOPS
  const move = 60n * STROOPS
  if (capacity < move) {
    throw new Error(
      `the pool can only absorb ${xlm(capacity)} XLM, less than the ${xlm(move)} this test moves`,
    )
  }

  console.log('\ndeposit')
  const shares = (await invoke(
    vault,
    'deposit',
    [nativeToScVal(admin, { type: 'address' }), nativeToScVal(deposit, { type: 'i128' })],
    signer,
  )) as bigint
  console.log(`  ${xlm(deposit)} XLM → ${xlm(shares)} shares`)

  console.log('\nrebalance (permissionless, policy-checked)')
  const moveArgs = struct([
    ['from', nativeToScVal(vault, { type: 'address' })],
    ['to', nativeToScVal(adapter, { type: 'address' })],
    ['amount', nativeToScVal(move, { type: 'i128' })],
  ])
  await invoke(vault, 'rebalance', [xdr.ScVal.scvVec([moveArgs])], signer)
  console.log(`  ${xlm(move)} XLM → blend-adapter`)

  const totalAssets = (await read(vault, 'total_assets', [], signer)) as bigint
  const price = (await read(vault, 'price_per_share', [], signer)) as bigint
  const venueValue = (await read(
    vault,
    'venue_value',
    [nativeToScVal(adapter, { type: 'address' })],
    signer,
  )) as bigint
  const position = (await read(
    adapter,
    'position_of',
    [nativeToScVal(vault, { type: 'address' })],
    signer,
  )) as bigint
  const adapterValue = (await read(
    adapter,
    'value_of',
    [nativeToScVal(vault, { type: 'address' })],
    signer,
  )) as bigint

  console.log('\nwhat the chain says')
  console.log(`  vault NAV        ${xlm(totalAssets)} XLM`)
  console.log(`  price per share  ${(Number(price) / 1e12).toFixed(9)}`)
  console.log(`  in the venue     ${xlm(venueValue)} XLM`)
  console.log(`  adapter bTokens  ${position}`)
  console.log(`  adapter values it ${xlm(adapterValue)} XLM`)

  if (adapterValue !== venueValue) {
    throw new Error('the vault and the adapter disagree about the position')
  }

  console.log('\nwithdraw everything')
  const out = (await invoke(
    vault,
    'withdraw',
    [
      nativeToScVal(admin, { type: 'address' }),
      nativeToScVal(admin, { type: 'address' }),
      nativeToScVal(shares, { type: 'i128' }),
    ],
    signer,
  )) as bigint
  const after = (await read(vault, 'total_assets', [], signer)) as bigint
  const left = (await read(
    adapter,
    'value_of',
    [nativeToScVal(vault, { type: 'address' })],
    signer,
  )) as bigint
  console.log(`  ${xlm(out)} XLM out, vault NAV now ${xlm(after)}, venue holds ${xlm(left)}`)

  if (out < deposit - 10_000n) throw new Error(`lost money on a round trip: ${xlm(out)} < ${xlm(deposit)}`)
  if (left !== 0n) throw new Error('the venue still holds a position after a full withdrawal')

  console.log(`\nADAPTER ${adapter}`)
  console.log(`VAULT   ${vault}`)
  console.log('\nall checks passed — real pool, real tokens, no mocks\n')
}

main().catch((error: unknown) => {
  console.error(`\nfailed: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
})
