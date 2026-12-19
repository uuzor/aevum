// Deploys the two Aevum contracts to testnet and proves them live.
//
//   npm run contracts:deploy    upload the wasm, create both contracts, print ids
//   npm run contracts:smoke     pay a batch, then deposit and withdraw through the pool
//
// The shield pool's verifying key is fixed at construction, so it is read from
// `circuits/build/vk.json` — the same key the committed fixture and the tests
// use. Run `npm run build` in `circuits/` first; a pool deployed against a
// different key would accept nothing.
//
// Run: node --env-file-if-exists=.env --import ./scripts/ts-resolve.mjs scripts/contracts.ts deploy
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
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

// The note sizes the pool accepts: 0.1, 1 and 10 USDC at 7 decimals. A note of
// every possible amount is its own fingerprint, so the pool only mints notes in
// a small set and the anonymity set becomes every unspent note of that size.
const DENOMINATIONS = (process.env.AEVUM_DENOMINATIONS?.trim() ?? '1000000,10000000,100000000')
  .split(',')
  .map((value) => BigInt(value.trim()))
  .filter((value) => value > 0n)

const server = new rpc.Server(RPC_URL, { allowHttp: RPC_URL.startsWith('http://') })

function payer(): Keypair {
  if (!existsSync('secrets/stellar-payer.json')) {
    throw new Error('run `npm run stellar:payer` first: no payer key to deploy from')
  }
  const stored = JSON.parse(readFileSync('secrets/stellar-payer.json', 'utf8')) as { secret: string }
  return Keypair.fromSecret(stored.secret)
}

async function submit(operation: xdr.Operation, signer: Keypair): Promise<rpc.Api.GetTransactionResponse> {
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
  console.log(`  wasm ${wasmPath.split('/').pop()} ${hash.toString('hex').slice(0, 16)}… (${wasm.length} bytes)`)
  return hash
}

async function create(wasmHash: Buffer, args: xdr.ScVal[], signer: Keypair, label: string): Promise<string> {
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

// BN254 points are laid out the way the host expects: G1 is x||y, G2 is
// x.c1||x.c0||y.c1||y.c0, all 32-byte big-endian. snarkjs gives G2 as [c0, c1],
// so the halves are swapped on the way in.
const be32 = (value: string | undefined): string => {
  if (value === undefined) throw new Error('malformed point: missing coordinate')
  return BigInt(value).toString(16).padStart(64, '0')
}
const g1 = (point: readonly string[]): Buffer => Buffer.from(be32(point[0]) + be32(point[1]), 'hex')
const g2 = (point: ReadonlyArray<readonly string[]>): Buffer =>
  Buffer.from(be32(point[0]?.[1]) + be32(point[0]?.[0]) + be32(point[1]?.[1]) + be32(point[1]?.[0]), 'hex')

function verificationKey(): xdr.ScVal {
  const vk = JSON.parse(readFileSync('circuits/build/vk.json', 'utf8')) as {
    vk_alpha_1: string[]
    vk_beta_2: string[][]
    vk_gamma_2: string[][]
    vk_delta_2: string[][]
    IC: string[][]
  }
  // Soroban requires map keys in canonical order, which for symbols is
  // alphabetical.
  const entries: Array<[string, xdr.ScVal]> = [
    ['alpha', xdr.ScVal.scvBytes(g1(vk.vk_alpha_1))],
    ['beta', xdr.ScVal.scvBytes(g2(vk.vk_beta_2))],
    ['delta', xdr.ScVal.scvBytes(g2(vk.vk_delta_2))],
    ['gamma', xdr.ScVal.scvBytes(g2(vk.vk_gamma_2))],
    ['ic', xdr.ScVal.scvVec(vk.IC.map((point) => xdr.ScVal.scvBytes(g1(point))))],
  ]
  return xdr.ScVal.scvMap(
    entries.map(([key, val]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val })),
  )
}

// A public signal arrives as a decimal string; the contract takes 32 big-endian
// bytes.
const fieldBytes = (decimal: string | undefined) => {
  if (decimal === undefined) throw new Error('the prover returned too few public signals')
  return xdr.ScVal.scvBytes(Buffer.from(BigInt(decimal).toString(16).padStart(64, '0'), 'hex'))
}

// Every leaf the pool holds for an asset, in deposit order, read back from the
// pool's own events — a proof is only good against the tree as it stands.
async function poolLeaves(shield: string, asset: Address): Promise<bigint[]> {
  const latest = await server.getLatestLedger()
  const events = await server.getEvents({
    startLedger: Math.max(1, latest.sequence - 10_000),
    filters: [{ type: 'contract', contractIds: [shield] }],
    limit: 200,
  })
  const found: Array<[number, bigint]> = []
  for (const event of events.events) {
    const [kind, index] = event.topic.map((topic) => scValToNative(topic))
    if (kind !== 'deposit' && kind !== 'gift') continue
    const [leaf, eventAsset] = scValToNative(event.value) as [Buffer, Address]
    if (eventAsset.toString() !== asset.toString()) continue
    found.push([Number(index), BigInt('0x' + Buffer.from(leaf).toString('hex'))])
  }
  return found.sort((a, b) => a[0] - b[0]).map(([, leaf]) => leaf)
}

function contractId(name: 'AEVUM_BATCH_PAY' | 'AEVUM_SHIELD_POOL'): string {
  const value = process.env[name]?.trim() ?? ''
  if (!/^C[A-Z2-7]{55}$/.test(value)) {
    throw new Error(`set ${name} (C…) — printed by \`npm run contracts:deploy\``)
  }
  return value
}

async function deploy(): Promise<void> {
  const signer = payer()
  const admin = signer.publicKey()
  console.log(`deploying from ${admin} on ${RPC_URL}`)

  const batchHash = await upload(`${WASM_DIR}/batch_pay.wasm`, signer)
  const batchPay = await create(
    batchHash,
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

  const shieldHash = await upload(`${WASM_DIR}/shield_pool.wasm`, signer)
  const shield = await create(
    shieldHash,
    [
      nativeToScVal(admin, { type: 'address' }),
      verificationKey(),
      xdr.ScVal.scvVec(DENOMINATIONS.map((value) => nativeToScVal(value, { type: 'i128' }))),
    ],
    signer,
    'shield-pool',
  )
  console.log(
    `shield-pool ${shield}  (notes of ${DENOMINATIONS.map((value) => value.toString()).join(' / ')} stroops)`,
  )

  console.log('\nAdd these to .env:\n')
  console.log(`AEVUM_BATCH_PAY=${batchPay}`)
  console.log(`AEVUM_SHIELD_POOL=${shield}`)
}

// Circle's testnet USDC, by issuer. The contract id is derived, not hardcoded:
// a mistyped SAC id is a pool that holds the wrong token.
function usdc(): Address {
  const configured = process.env.AEVUM_ASSET?.trim()
  if (configured) return new Address(configured)
  const asset = new Asset('USDC', 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5')
  return new Address(asset.contractId(PASSPHRASE))
}

/// A `#[contracttype]` struct is a map with symbol keys, sorted canonically.
function struct(entries: Array<[string, xdr.ScVal]>): xdr.ScVal {
  return xdr.ScVal.scvMap(
    [...entries]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, val]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val })),
  )
}

function proofValue(proof: { pi_a: string[]; pi_b: string[][]; pi_c: string[] }): xdr.ScVal {
  return struct([
    ['a', xdr.ScVal.scvBytes(g1(proof.pi_a))],
    ['b', xdr.ScVal.scvBytes(g2(proof.pi_b))],
    ['c', xdr.ScVal.scvBytes(g1(proof.pi_c))],
  ])
}

async function invoke(contract: string, fn: string, args: xdr.ScVal[], signer: Keypair) {
  const result = await submit(
    Operation.invokeContractFunction({ contract, function: fn, args }),
    signer,
  )
  if (result.status !== 'SUCCESS') throw new Error(`${fn} failed: ${result.status}`)
  return result.returnValue
}

const at = <T>(items: T[], index: number): T => {
  const item = items[index]
  if (item === undefined) throw new Error(`missing item ${index}`)
  return item
}

const fieldBytes32 = (value: bigint) => Buffer.from(value.toString(16).padStart(64, '0'), 'hex')
const randomField = () => BigInt('0x' + randomBytes(31).toString('hex'))

/// A fresh account needs XLM and a USDC trustline before the pool can pay it.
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

/// What a batch actually costs, read from a simulation: the instruction count
/// the host priced, and the resource fee in stroops.
async function simulateCost(
  operation: xdr.Operation,
  signer: Keypair,
): Promise<{ instructions: number; fee: string } | undefined> {
  const tx = new TransactionBuilder(await server.getAccount(signer.publicKey()), {
    fee: '1000000',
    networkPassphrase: PASSPHRASE,
  })
    .addOperation(operation)
    .setTimeout(60)
    .build()
  const simulated = await server.simulateTransaction(tx)
  if (rpc.Api.isSimulationError(simulated)) return undefined
  return {
    instructions: simulated.transactionData.build().resources.instructions,
    fee: simulated.minResourceFee,
  }
}

async function smoke(): Promise<void> {
  const signer = payer()
  const asset = usdc()
  const batchPay = contractId('AEVUM_BATCH_PAY')
  const shield = contractId('AEVUM_SHIELD_POOL')

  const read = async (contract: string, fn: string, args: xdr.ScVal[] = []) => {
    const tx = new TransactionBuilder(await server.getAccount(signer.publicKey()), {
      fee: '1000000',
      networkPassphrase: PASSPHRASE,
    })
      .addOperation(Operation.invokeContractFunction({ contract, function: fn, args }))
      .setTimeout(60)
      .build()
    const sim = await server.simulateTransaction(tx)
    if (rpc.Api.isSimulationError(sim)) throw new Error(`${fn}: ${sim.error}`)
    return sim.result?.retval ? scValToNative(sim.result.retval) : undefined
  }

  console.log(`batch-pay   ${batchPay}`)
  console.log(`  fee_bps ${await read(batchPay, 'fee_bps')}  cap ${await read(batchPay, 'max_fee_bps')}`)

  const recipients = [Keypair.random(), Keypair.random(), Keypair.random()]
  for (const recipient of recipients) await openAccount(recipient, asset)
  const amounts = [1_000_000n, 2_500_000n, 4_000_000n]
  const payments = recipients.map((kp, i) =>
    struct([
      ['amount', nativeToScVal(amounts[i], { type: 'i128' })],
      ['to', nativeToScVal(kp.publicKey(), { type: 'address' })],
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
  console.log(
    `  paid 3 recipients ${amounts.reduce((a, b) => a + b, 0n)} stroops, fee ${scValToNative(fee!)}`,
  )

  console.log(`shield-pool ${shield}`)
  const denominations = ((await read(shield, 'denominations')) as bigint[] | undefined) ?? []
  console.log(`  denominations ${denominations.join(' / ')} stroops`)
  const note = denominations[0]
  if (note === undefined) throw new Error('the pool accepts no denominations')

  // Two notes in one deposit: composing a payment out of denominations is the
  // normal case, and it should cost one transaction.
  const kit = await import('../circuits/note.mjs').then((module) => module.createNoteKit())
  const notes = [
    kit.note(randomField(), randomField(), note),
    kit.note(randomField(), randomField(), note),
  ]
  await invoke(
    shield,
    'deposit_many',
    [
      nativeToScVal(signer.publicKey(), { type: 'address' }),
      nativeToScVal(asset, { type: 'address' }),
      xdr.ScVal.scvVec(
        notes.map((deposited) =>
          struct([
            ['amount', nativeToScVal(note, { type: 'i128' })],
            ['commitment', xdr.ScVal.scvBytes(fieldBytes32(deposited.commitment))],
          ]),
        ),
      ),
    ],
    signer,
  )
  console.log(`  deposited ${notes.length} notes of ${note} stroops in one transaction`)

  // Events land with the ledger that closed the deposit, and the RPC's index can
  // trail it by a moment.
  let leaves: bigint[] = []
  let indices: number[] = []
  for (let attempt = 0; attempt < 10 && indices.length !== notes.length; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 2000))
    leaves = await poolLeaves(shield, asset)
    const found = notes.map((deposited) => leaves.findIndex((leaf) => leaf === deposited.leaf))
    indices = found.every((index) => index >= 0) ? found : []
  }
  if (indices.length !== notes.length) {
    throw new Error(`the deposit did not reach the tree (${leaves.length} leaves seen)`)
  }
  console.log(`  tree holds ${leaves.length} leaves, the new notes are at ${indices.join(' and ')}`)

  const payees = [Keypair.random(), Keypair.random()]
  for (const payee of payees) await openAccount(payee, asset)

  const proved = notes.map((deposited, i) => {
    const output = execFileSync('node', ['circuits/prove.mjs'], {
      input: JSON.stringify({
        secret: '0x' + deposited.secret.toString(16),
        salt: '0x' + deposited.salt.toString(16),
        amount: note.toString(),
        leaves: leaves.map((leaf) => '0x' + leaf.toString(16)),
        index: at(indices, i),
        recipient: at(payees, i).publicKey(),
        relayer: null,
        relayerFee: '0',
      }),
      encoding: 'utf8',
    })
    return JSON.parse(output) as {
      proof: { pi_a: string[]; pi_b: string[][]; pi_c: string[] }
      public: string[]
    }
  })

  // One transaction, two spends, two payouts: the pool's balance moves once.
  const settle = Operation.invokeContractFunction({
    contract: shield,
    function: 'withdraw_many',
    args: [
      nativeToScVal(asset, { type: 'address' }),
      xdr.ScVal.scvVec(
        proved.map((settled, i) =>
          struct([
            ['amount', nativeToScVal(note, { type: 'i128' })],
            ['nullifier_hash', fieldBytes(settled.public[1])],
            ['proof', proofValue(settled.proof)],
            ['recipient', nativeToScVal(at(payees, i).publicKey(), { type: 'address' })],
            ['relayer', xdr.ScVal.scvVoid()],
            ['relayer_fee', nativeToScVal(0, { type: 'i128' })],
            ['root', fieldBytes(settled.public[0])],
          ]),
        ),
      ),
    ],
  })
  const cost = await simulateCost(settle, signer)
  await submit(settle, signer)
  console.log(
    `  settled ${proved.length} notes in one transaction` +
      (cost ? ` (${cost.instructions} cpu instructions, ${cost.fee} stroops of resource fee)` : ''),
  )
  for (const settled of proved) {
    const spent = await read(shield, 'is_spent', [fieldBytes(settled.public[1])])
    console.log(`  nullifier spent: ${spent}`)
  }
}

const command = process.argv[2] ?? 'deploy'
if (command === 'deploy') await deploy()
else if (command === 'smoke') await smoke()
else {
  console.error('usage: contracts.ts deploy|smoke')
  process.exitCode = 1
}
