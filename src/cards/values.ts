/**
 * Money and keys for cards.
 *
 * Limits are stored as NUMERIC and compared in stroops, because a per-charge cap
 * is an exact comparison: `0.1 + 0.2` in a float is how a card lets a 0.30 charge
 * through a 0.30 limit or refuses it, depending on the day.
 */
import { createHash } from 'node:crypto'

import { Keypair, StrKey } from '@stellar/stellar-sdk'

import { CardError } from './errors.ts'

const STROOP_SCALE = 10_000_000n
const AMOUNT_PATTERN = /^\d+(\.\d{1,7})?$/

export function toStroops(value: string): bigint {
  const text = value.trim()
  if (!AMOUNT_PATTERN.test(text)) {
    throw new CardError('INVALID_CARD', 'amounts must be decimal with at most seven places')
  }
  const [whole, fraction = ''] = text.split('.')
  const stroops = BigInt(whole ?? '0') * STROOP_SCALE + BigInt(fraction.padEnd(7, '0'))
  if (stroops <= 0n) throw new CardError('INVALID_CARD', 'amounts must be greater than zero')
  return stroops
}

export function fromStroops(stroops: bigint): string {
  if (stroops === 0n) return '0'
  const whole = stroops / STROOP_SCALE
  const fraction = (stroops % STROOP_SCALE).toString().padStart(7, '0').replace(/0+$/, '')
  return fraction === '' ? whole.toString() : `${whole}.${fraction}`
}

/** Seven places is the network's limit, so a longer one is truncated rather than sent. */
export function normalizeAmount(value: string): string {
  return fromStroops(toStroops(value))
}

export function isAccountAddress(address: string): boolean {
  try {
    return StrKey.isValidEd25519PublicKey(address)
  } catch {
    return false
  }
}

export interface AgentKey {
  /** The agent's Ed25519 secret (`S…`). Shown once, then held sealed or not at all. */
  secret: string
  /** The same key as an address (`G…`), which is what the rule registers. */
  address: string
  /** 32-byte public key, hex: the External signer's key data. */
  publicKey: string
  hash: string
  hint: string
}

/**
 * The agent's credential is a real Stellar keypair, because the contract
 * verifies a signature — not a bearer token we compare.
 */
export function mintAgentKey(): AgentKey {
  const keypair = Keypair.random()
  const secret = keypair.secret()
  return {
    secret,
    address: keypair.publicKey(),
    publicKey: Buffer.from(keypair.rawPublicKey()).toString('hex'),
    hash: hashAgentKey(secret),
    hint: keypair.publicKey().slice(-4),
  }
}

export function hashAgentKey(secret: string): string {
  return createHash('sha256').update(secret.trim()).digest('hex')
}

export function isAgentSecret(value: string): boolean {
  try {
    return StrKey.isValidEd25519SecretSeed(value.trim())
  } catch {
    return false
  }
}

export function addressOf(secret: string): { address: string; publicKey: string } {
  const keypair = Keypair.fromSecret(secret)
  return { address: keypair.publicKey(), publicKey: Buffer.from(keypair.rawPublicKey()).toString('hex') }
}

/**
 * Memos are free text from an agent, and a Stellar memo is 28 bytes. Refusing an
 * over-long one at the edge is better than a card that fails after the balance
 * check, and replacing it silently would mislabel the payment.
 */
export function normalizeMemo(value: string | undefined): string | null {
  if (value === undefined) return null
  const memo = value.trim()
  if (memo === '') return null
  if (Buffer.byteLength(memo, 'utf8') > 28) {
    throw new CardError('INVALID_CARD', 'a memo is at most 28 bytes; shorten it rather than lose it')
  }
  return memo
}

/**
 * NUMERIC columns and SUM() come back as `0` / `12.0000000`, and a limit check
 * has to treat both as the numbers they are. `toStroops` refuses zero on purpose,
 * because a charge of zero is a mistake; a running total of zero is not.
 */
export function stroopsOrZero(value: string): bigint {
  const text = value.trim()
  if (text === '' || text === '0') return 0n
  const normalized = trimTrailingZeros(text)
  return normalized === '0' ? 0n : toStroops(normalized)
}

/** `20.0000000` → `20`, without touching a value that needs its places. */
export function trimTrailingZeros(value: string): string {
  const text = value.trim()
  if (!/^-?\d+(\.\d+)?$/.test(text)) return text
  return text.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')
}
