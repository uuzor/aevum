/**
 * A software WebAuthn authenticator, for scripts.
 *
 * The smart account's owner is a passkey. A browser gets one from Touch ID; a
 * Node script has to make one itself. This is the smallest thing that satisfies
 * what the verifier contract actually checks: a `webauthn.get` client data blob
 * whose challenge is the payload, authenticator data with the user-present and
 * user-verified bits set, and an ECDSA P-256 signature over
 * `authenticatorData || sha256(clientDataJSON)`.
 *
 * Test and demo use only. A real passkey never leaves the device that made it;
 * this one lives in the process, which is exactly what makes it not a passkey.
 */
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign as signWith,
  type KeyObject,
} from 'node:crypto'

/** The subset of a P-256 JWK this file uses; `JsonWebKey` is missing under the server's lib set. */
export interface P256Jwk {
  kty: string
  crv: string
  x: string
  y: string
  d?: string
}

const RP_ID = 'aevum.local'
const ORIGIN = `https://${RP_ID}`

export function base64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url')
}

function sha256(...parts: Uint8Array[]): Buffer {
  const hash = createHash('sha256')
  for (const part of parts) hash.update(part)
  return hash.digest()
}

/** Uncompressed P-256 point, 0x04 || X || Y. */
function uncompressed(publicKey: KeyObject): Uint8Array {
  const jwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string }
  return Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')])
}

/** DER `SEQUENCE { INTEGER r, INTEGER s }` → the 64-byte r||s the chain wants. */
export function derToCompact(der: Uint8Array): Uint8Array {
  let offset = 0
  if (der[offset++] !== 0x30) throw new Error('not a DER sequence')
  let length = der[offset++]!
  if ((length & 0x80) !== 0) {
    const size = length & 0x7f
    length = 0
    for (let i = 0; i < size; i += 1) length = (length << 8) | der[offset++]!
  }
  const readInteger = (): Buffer => {
    if (der[offset++] !== 0x02) throw new Error('not a DER integer')
    const size = der[offset++]!
    let value = Buffer.from(der.subarray(offset, offset + size))
    offset += size
    while (value.length > 32 && value[0] === 0) value = value.subarray(1)
    return Buffer.concat([Buffer.alloc(32 - value.length), value])
  }
  return Buffer.concat([readInteger(), readInteger()])
}

export interface SoftAuthenticator {
  credentialId: string
  publicKey: Uint8Array
  webAuthn: {
    startRegistration: (args: { optionsJSON: { challenge: string } }) => Promise<Record<string, unknown>>
    startAuthentication: (args: { optionsJSON: { challenge: string } }) => Promise<Record<string, unknown>>
  }
}

export function createSoftAuthenticator(existing?: P256Jwk): SoftAuthenticator & { jwk: P256Jwk } {
  const { publicKey, privateKey } =
    existing === undefined
      ? generateKeyPairSync('ec', { namedCurve: 'P-256' })
      : {
          // `JsonWebKey` is not in the server's lib set but is what `jwk` accepts.
          publicKey: createPublicKey({ key: existing as never, format: 'jwk' }),
          privateKey: createPrivateKey({ key: existing as never, format: 'jwk' }),
        }
  const raw = uncompressed(publicKey)
  const credentialId = base64Url(sha256(raw).subarray(0, 16))
  const rpIdHash = sha256(Buffer.from(RP_ID))
  const credentialIdBytes = Buffer.from(credentialId, 'base64url')

  const clientData = (type: string, challenge: string): string =>
    JSON.stringify({ type, challenge, origin: ORIGIN, crossOrigin: false })

  return {
    credentialId,
    publicKey: raw,
    jwk: privateKey.export({ format: 'jwk' }) as P256Jwk,

    webAuthn: {
      async startRegistration({ optionsJSON }) {
        return {
          id: credentialId,
          rawId: credentialId,
          type: 'public-key',
          clientExtensionResults: {},
          response: {
            clientDataJSON: base64Url(Buffer.from(clientData('webauthn.create', optionsJSON.challenge))),
            // The kit reads the raw key off this field before it parses any attestation.
            publicKey: base64Url(raw),
            attestationObject: base64Url(Buffer.alloc(0)),
            transports: ['internal'],
          },
        }
      },

      async startAuthentication({ optionsJSON }) {
        const json = Buffer.from(clientData('webauthn.get', optionsJSON.challenge))
        // flags: user present | user verified; backup bits clear, which the
        // verifier requires to be either both set or both clear.
        const authData = Buffer.concat([rpIdHash, Buffer.from([0x05, 0, 0, 0, 0])])
        // Node hashes what it is given, and the contract verifies over
        // sha256(authData || sha256(clientData)): hand it that preimage once.
        const der = signWith('sha256', Buffer.concat([authData, sha256(json)]), {
          key: privateKey,
          dsaEncoding: 'der',
        })

        return {
          id: credentialId,
          rawId: credentialId,
          type: 'public-key',
          clientExtensionResults: {},
          response: {
            clientDataJSON: base64Url(json),
            authenticatorData: base64Url(authData),
            // DER: the kit compacts it for the contract, and its parser is strict
            // about the ASN.1 wrapper, so this is the shape it wants.
            signature: base64Url(der),
            userHandle: base64Url(credentialIdBytes),
          },
        }
      },
    },
  }
}
