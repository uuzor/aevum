// Builds the withdrawal circuit, runs the (dev) Groth16 setup, proves the two
// fixture notes, and writes the verifying key plus both proofs into
// `contracts/shield-pool/src/fixture.rs` so `cargo test` can verify a real proof
// through the contract.
//
// The ceremony here is a *development* one: the toxic waste is a fixed string.
// A production deployment needs a real multi-party ceremony, and the resulting
// verifying key is then baked in at construction, exactly as this one is.
//
//   npm run build     regenerate everything
//   npm test          re-prove and fail if the committed fixture no longer matches

import { Address } from '@stellar/stellar-sdk'
import { buildPoseidon } from 'circomlibjs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const HERE = import.meta.dirname
const BUILD = path.join(HERE, 'build')
const FIXTURE_RS = path.join(HERE, '..', 'contracts', 'shield-pool', 'src', 'fixture.rs')
const BIN = path.join(HERE, 'node_modules', '.bin')

const DEPTH = 20
const AMOUNT = 250000000n // 25 USDC at 7 decimals
const RELAYER_FEE = 1000n
// Contract addresses, not accounts: a C-address holds an asset without a
// trustline, so the fixture proves the payout path without the test having to
// stand up account entries. A live payout uses real accounts, which do need one.
const RECIPIENT = Address.contract(Buffer.alloc(32, 0x11)).toString()
const RECIPIENT_2 = Address.contract(Buffer.alloc(32, 0x33)).toString()
const RELAYER = Address.contract(Buffer.alloc(32, 0x22)).toString()
const MESSAGE = 'rent money, from someone who would rather not say'

const check = process.argv.includes('--check')

const run = (bin, args) => {
  process.stderr.write(`$ ${bin} ${args.join(' ')}\n`)
  execFileSync(path.join(BIN, bin), args, { cwd: BUILD, stdio: ['ignore', 'ignore', 'inherit'] })
}

const exists = (file) => fs.existsSync(path.join(BUILD, file))

fs.mkdirSync(BUILD, { recursive: true })
fs.copyFileSync(path.join(HERE, 'withdraw.circom'), path.join(BUILD, 'withdraw.circom'))

if (!exists('withdraw.r1cs')) {
  run('circom2', ['withdraw.circom', '--r1cs', '--wasm', '--sym', '-l', path.join(HERE, 'node_modules')])
}

// 2^15 covers the circuit's 11,849 wires with room to spare.
if (!exists('pot15_final.ptau')) {
  run('snarkjs', ['powersoftau', 'new', 'bn128', '15', 'pot15_0.ptau'])
  run('snarkjs', ['powersoftau', 'contribute', 'pot15_0.ptau', 'pot15_1.ptau', '--name=aevum dev', '-e=aevum dev ceremony 1'])
  run('snarkjs', ['powersoftau', 'prepare', 'phase2', 'pot15_1.ptau', 'pot15_final.ptau'])
}

if (!exists('withdraw_0001.zkey')) {
  run('snarkjs', ['groth16', 'setup', 'withdraw.r1cs', 'pot15_final.ptau', 'withdraw_0000.zkey'])
  run('snarkjs', ['zkey', 'contribute', 'withdraw_0000.zkey', 'withdraw_0001.zkey', '--name=aevum dev 2', '-e=aevum dev ceremony 2'])
}

run('snarkjs', ['zkey', 'export', 'verificationkey', 'withdraw_0001.zkey', 'vk.json'])

const poseidon = await buildPoseidon()
const F = poseidon.F
const P = (...xs) => F.toObject(poseidon(xs))
const hex = (v) => '0x' + BigInt(v).toString(16).padStart(64, '0')

// The same rule the contract uses: sha256 of the address's ScVal XDR, with the
// top byte cleared so the result is always below the BN254 scalar modulus.
const addressField = (strkey) => {
  const digest = createHash('sha256').update(Address.fromString(strkey).toScVal().toXDR()).digest()
  digest[0] = 0
  return BigInt('0x' + digest.toString('hex'))
}

const note = (secretByte, saltByte) => {
  const secret = BigInt('0x' + String(secretByte).repeat(31))
  const salt = BigInt('0x' + String(saltByte).repeat(31))
  const commitment = P(secret, salt)
  return { secret, salt, commitment, leaf: P(commitment, AMOUNT), nullifier: P(secret) }
}

// The empty subtree at height `level` is zeros[level] = Poseidon(zeros[level-1],
// zeros[level-1]), which is what the contract's frontier uses when it hashes a
// node against an empty right sibling. Padding with a bare 0 at every level
// produces a root the contract will never agree with.
const zeros = [0n]
for (let i = 0; i < DEPTH; i++) zeros.push(P(zeros[i], zeros[i]))

const pathFor = (leaves, index) => {
  let layer = [...leaves]
  let idx = index
  const path = []
  for (let level = 0; level < DEPTH; level++) {
    if (layer.length % 2 === 1) layer.push(zeros[level])
    path.push(layer[idx ^ 1] ?? zeros[level])
    const next = []
    for (let i = 0; i < layer.length; i += 2) next.push(P(layer[i], layer[i + 1]))
    layer = next
    idx = Math.floor(idx / 2)
  }
  return path
}

const rootOf = (leaves) => {
  let layer = [...leaves]
  for (let level = 0; level < DEPTH; level++) {
    if (layer.length % 2 === 1) layer.push(zeros[level])
    const next = []
    for (let i = 0; i < layer.length; i += 2) next.push(P(layer[i], layer[i + 1]))
    layer = next
  }
  return layer[0]
}

const indicesFor = (index) => Array.from({ length: DEPTH }, (_, i) => (index >> i) & 1)

const noteA = note('11', '22')
const noteB = note('33', '44')
const noteC = note('77', '88')
const giftNote = note('55', '66')
const leaves = [noteA.leaf, noteB.leaf, noteC.leaf]
const root = rootOf(leaves)

const prove = (name, input) => {
  fs.writeFileSync(path.join(BUILD, `${name}.input.json`), JSON.stringify(input, null, 2))
  run('snarkjs', ['groth16', 'fullprove', `${name}.input.json`, 'withdraw_js/withdraw.wasm', 'withdraw_0001.zkey', `${name}.proof.json`, `${name}.public.json`])
  return {
    proof: JSON.parse(fs.readFileSync(path.join(BUILD, `${name}.proof.json`), 'utf8')),
    public: JSON.parse(fs.readFileSync(path.join(BUILD, `${name}.public.json`), 'utf8')),
  }
}

const base = (n, index) => ({
  root: hex(root),
  nullifierHash: hex(n.nullifier),
  amount: AMOUNT.toString(),
  commitment: hex(n.commitment),
  secret: hex(n.secret),
  salt: hex(n.salt),
  pathElements: pathFor(leaves, index).map(hex),
  pathIndices: indicesFor(index),
})

const withdraw = prove('withdraw', {
  ...base(noteA, 0),
  recipient: hex(addressField(RECIPIENT)),
  relayer: hex(addressField(RELAYER)),
  relayerFee: RELAYER_FEE.toString(),
  newCommitment: '0',
})

const gift = prove('gift', {
  ...base(noteB, 1),
  recipient: '0',
  relayer: '0',
  relayerFee: '0',
  newCommitment: hex(giftNote.commitment),
})

// A second payout, so a settlement batch has two notes to spend.
const batch = prove('batch', {
  ...base(noteC, 2),
  recipient: hex(addressField(RECIPIENT_2)),
  relayer: '0',
  relayerFee: '0',
  newCommitment: '0',
})

for (const [name, proved] of Object.entries({ withdraw, gift, batch })) {
  if (BigInt(proved.public[0]) !== root) {
    throw new Error(`the circuit and this script disagree about the Merkle root (${name})`)
  }
}

const be32 = (dec) => BigInt(dec).toString(16).padStart(64, '0')
const g1 = (p) => be32(p[0]) + be32(p[1])
const g2 = (p) => be32(p[0][1]) + be32(p[0][0]) + be32(p[1][1]) + be32(p[1][0])
const arr = (h) => '[' + (h.match(/../g) ?? []).map((b) => '0x' + b).join(', ') + ']'

const vk = JSON.parse(fs.readFileSync(path.join(BUILD, 'vk.json'), 'utf8'))

const out = `// Generated by \`npm run build\` in \`circuits/\`. Do not edit.
//
// Three real Groth16 proofs against one verifying key: a payment, a gift minted
// from a second note, and a second payment for a settlement batch — all proved
// against a three-leaf tree. The tests in \`test.rs\` deposit the notes and spend
// them through the contract, so the circuit, the on-chain leaf, the Merkle path
// and the verifier are all exercised together.

pub const VK_ALPHA: [u8; 64] = ${arr(g1(vk.vk_alpha_1))};
pub const VK_BETA: [u8; 128] = ${arr(g2(vk.vk_beta_2))};
pub const VK_GAMMA: [u8; 128] = ${arr(g2(vk.vk_gamma_2))};
pub const VK_DELTA: [u8; 128] = ${arr(g2(vk.vk_delta_2))};

pub const VK_IC: [[u8; 64]; ${vk.IC.length}] = [
${vk.IC.map((p) => '    ' + arr(g1(p)) + ',').join('\n')}
];

pub const AMOUNT: i128 = ${AMOUNT};
pub const DENOMINATIONS: [i128; 1] = [AMOUNT];
pub const RELAYER_FEE: i128 = ${RELAYER_FEE};
pub const RECIPIENT: &str = "${RECIPIENT}";
pub const RECIPIENT_2: &str = "${RECIPIENT_2}";
pub const RELAYER: &str = "${RELAYER}";
pub const MESSAGE: &[u8] = b"${MESSAGE}";

pub const ROOT: [u8; 32] = ${arr(be32(root))};

pub const NOTE_A_COMMITMENT: [u8; 32] = ${arr(be32(noteA.commitment))};
pub const NOTE_A_NULLIFIER: [u8; 32] = ${arr(be32(noteA.nullifier))};
pub const NOTE_A_PROOF: ([u8; 64], [u8; 128], [u8; 64]) = (
    ${arr(g1(withdraw.proof.pi_a))},
    ${arr(g2(withdraw.proof.pi_b))},
    ${arr(g1(withdraw.proof.pi_c))},
);

pub const NOTE_B_COMMITMENT: [u8; 32] = ${arr(be32(noteB.commitment))};
pub const NOTE_B_NULLIFIER: [u8; 32] = ${arr(be32(noteB.nullifier))};
pub const NOTE_B_PROOF: ([u8; 64], [u8; 128], [u8; 64]) = (
    ${arr(g1(gift.proof.pi_a))},
    ${arr(g2(gift.proof.pi_b))},
    ${arr(g1(gift.proof.pi_c))},
);

pub const NOTE_C_COMMITMENT: [u8; 32] = ${arr(be32(noteC.commitment))};
pub const NOTE_C_NULLIFIER: [u8; 32] = ${arr(be32(noteC.nullifier))};
pub const NOTE_C_PROOF: ([u8; 64], [u8; 128], [u8; 64]) = (
    ${arr(g1(batch.proof.pi_a))},
    ${arr(g2(batch.proof.pi_b))},
    ${arr(g1(batch.proof.pi_c))},
);

pub const GIFT_COMMITMENT: [u8; 32] = ${arr(be32(giftNote.commitment))};
`

// Groth16 proving is randomised, so two runs give two valid proofs. What has to
// stay fixed is everything else — the verifying key, the root, the commitments,
// the nullifiers — so the check compares the fixture with the proof bytes masked
// out, and separately confirms that fresh proofs verify against the key.
const withoutProofs = (text) =>
  text.replace(/pub const NOTE_[ABC]_PROOF:[\s\S]*?\n\);/g, 'pub const NOTE_X_PROOF: masked;')

if (check) {
  if (!fs.existsSync(FIXTURE_RS)) throw new Error('no committed fixture to compare against')
  for (const name of ['withdraw', 'gift', 'batch']) {
    run('snarkjs', ['groth16', 'verify', 'vk.json', `${name}.public.json`, `${name}.proof.json`])
  }
  if (withoutProofs(fs.readFileSync(FIXTURE_RS, 'utf8')) !== withoutProofs(out)) {
    throw new Error('fixture.rs is stale: run `npm run build` in circuits/ and commit the result')
  }
  console.log('fixture.rs matches the circuit, and every fresh proof verifies')
} else {
  fs.writeFileSync(FIXTURE_RS, out)
  console.log(`wrote ${path.relative(HERE, FIXTURE_RS)}`)
}

console.log(`root ${hex(root)}`)
console.log(`vk.IC ${vk.IC.length} points, public signals ${withdraw.public.length}`)
