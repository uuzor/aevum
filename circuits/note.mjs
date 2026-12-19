// The note arithmetic, shared by the build script and the live prover so the
// browser, the tests and the smoke test cannot drift apart.
//
// A note is `(secret, salt)`; `commitment = Poseidon(secret, salt)`;
// `leaf = Poseidon(commitment, amount)`; `nullifier = Poseidon(secret)`. The
// contract recomputes the leaf from the commitment and the amount at deposit,
// which is what stops a note from claiming to be worth more than was paid in.

import { Address } from '@stellar/stellar-sdk'
import { buildPoseidon } from 'circomlibjs'
import { createHash } from 'node:crypto'

export const DEPTH = 20

export async function createNoteKit() {
  const poseidon = await buildPoseidon()
  const F = poseidon.F
  const P = (...xs) => F.toObject(poseidon(xs))

  // Empty subtree at height `level`: Poseidon(zeros[level-1], zeros[level-1]).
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

  const note = (secret, salt, amount) => ({
    secret,
    salt,
    amount,
    commitment: P(secret, salt),
    leaf: P(P(secret, salt), amount),
    nullifier: P(secret),
  })

  // The contract's rule: sha256 of the address's ScVal XDR, top byte cleared.
  const addressField = (strkey) => {
    const digest = createHash('sha256').update(Address.fromString(strkey).toScVal().toXDR()).digest()
    digest[0] = 0
    return BigInt('0x' + digest.toString('hex'))
  }

  return { P, zeros, pathFor, rootOf, indicesFor, note, addressField }
}

export const hex = (v) => '0x' + BigInt(v).toString(16).padStart(64, '0')
