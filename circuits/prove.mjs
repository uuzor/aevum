// Proves one spend for a live caller: reads a JSON request on stdin, writes the
// proof and the public signals as JSON on stdout.
//
//   { "secret": "0x…", "salt": "0x…", "amount": "250000000",
//     "leaves": ["0x…", …], "index": 0,
//     "recipient": "G…" | null, "relayer": "G…" | null,
//     "relayerFee": "0", "newCommitment": "0x…" | null }
//
// `leaves` is every leaf the pool holds for the asset, in deposit order — the
// caller reads them from the pool's deposit events.

import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createNoteKit, hex, DEPTH } from './note.mjs'

const BUILD = path.join(import.meta.dirname, 'build')
const request = JSON.parse(fs.readFileSync(0, 'utf8'))

const kit = await createNoteKit()
const amount = BigInt(request.amount)
const secret = BigInt(request.secret)
const salt = BigInt(request.salt)
const leaves = request.leaves.map((leaf) => BigInt(leaf))

if (leaves.length === 0) throw new Error('no leaves: the pool is empty')

const note = kit.note(secret, salt, amount)
if (leaves[request.index] !== note.leaf) {
  throw new Error('the note at that index is not this note')
}

const root = kit.rootOf(leaves)
const input = {
  root: hex(root),
  nullifierHash: hex(note.nullifier),
  amount: amount.toString(),
  recipient: request.recipient ? hex(kit.addressField(request.recipient)) : '0',
  relayer: request.relayer ? hex(kit.addressField(request.relayer)) : '0',
  relayerFee: BigInt(request.relayerFee ?? 0).toString(),
  newCommitment: request.newCommitment ? request.newCommitment : '0',
  commitment: hex(note.commitment),
  secret: hex(secret),
  salt: hex(salt),
  pathElements: kit.pathFor(leaves, request.index).map(hex),
  pathIndices: kit.indicesFor(request.index),
}

const inputPath = path.join(BUILD, 'live.input.json')
const proofPath = path.join(BUILD, 'live.proof.json')
const publicPath = path.join(BUILD, 'live.public.json')
fs.writeFileSync(inputPath, JSON.stringify(input))

execFileSync(
  path.join(import.meta.dirname, 'node_modules', '.bin', 'snarkjs'),
  ['groth16', 'fullprove', inputPath, path.join(BUILD, 'withdraw_js', 'withdraw.wasm'), path.join(BUILD, 'withdraw_0001.zkey'), proofPath, publicPath],
  { stdio: ['ignore', 'ignore', 'inherit'] },
)

process.stdout.write(
  JSON.stringify({
    depth: DEPTH,
    root: hex(root),
    nullifier: hex(note.nullifier),
    commitment: hex(note.commitment),
    leaf: hex(note.leaf),
    amount: amount.toString(),
    proof: JSON.parse(fs.readFileSync(proofPath, 'utf8')),
    public: JSON.parse(fs.readFileSync(publicPath, 'utf8')),
  }),
)
