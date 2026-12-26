/**
 * The card spend keys, sealed at rest.
 *
 * A card is only as honest as its issuer, and this is our half of that: the key
 * that moves money off a card is ours, so a limit cannot be argued with. It also
 * means that key has to sit in Postgres, which means it is encrypted with a key
 * that does not.
 *
 * `CARDS_KEK` is that key: 32 bytes, hex. Without it we derive one from
 * `JWT_SECRET` with HKDF, so a deployment that already signs sessions can issue
 * cards without another secret to forget — but rotating `JWT_SECRET` then makes
 * every existing card unspendable, so production should set `CARDS_KEK`.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'

import { CardError } from './errors.ts'

const PREFIX = 'v1'

function keyEncryptionKey(): Buffer {
  const explicit = process.env.CARDS_KEK?.trim()
  if (explicit !== undefined && explicit !== '') {
    const bytes = Buffer.from(explicit, 'hex')
    if (bytes.length !== 32) throw new CardError('CARD_KEYS_UNAVAILABLE', 'CARDS_KEK must be 32 bytes of hex')
    return bytes
  }

  const fallback = process.env.JWT_SECRET?.trim()
  if (fallback !== undefined && fallback !== '') {
    return Buffer.from(hkdfSync('sha256', fallback, 'aevum-agent-cards', 'card-spend-key', 32))
  }

  throw new CardError('CARD_KEYS_UNAVAILABLE', 'no card key available: set CARDS_KEK')
}

export function seal(plain: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', keyEncryptionKey(), iv)
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return [PREFIX, iv.toString('base64'), cipher.getAuthTag().toString('base64'), body.toString('base64')].join('.')
}

export function unseal(sealed: string): string {
  const [prefix, iv, tag, body] = sealed.split('.')
  if (prefix !== PREFIX || iv === undefined || tag === undefined || body === undefined) {
    throw new CardError('CARD_KEYS_UNAVAILABLE', 'sealed key is not in the format this build writes')
  }

  try {
    const decipher = createDecipheriv('aes-256-gcm', keyEncryptionKey(), Buffer.from(iv, 'base64'))
    decipher.setAuthTag(Buffer.from(tag, 'base64'))
    return Buffer.concat([decipher.update(Buffer.from(body, 'base64')), decipher.final()]).toString('utf8')
  } catch {
    // A wrong key and a tampered row look the same from here, and both mean the
    // card cannot spend. Say that instead of throwing a crypto stack at the caller.
    throw new CardError('CARD_KEYS_UNAVAILABLE', 'the card key cannot be opened with this deployment key')
  }
}
