import { Keypair, StrKey } from '@stellar/stellar-sdk'

const ED25519_SIGNATURE_BYTES = 64

/**
 * Only ed25519 accounts can sign. Contract accounts (`C...`) authenticate by
 * other means and must not fall through to a keypair check.
 */
export function isEd25519Address(address: string): boolean {
  try {
    return StrKey.isValidEd25519PublicKey(address)
  } catch {
    return false
  }
}

/**
 * SEP-53, not raw ed25519: the signed payload is
 * `sha256("Stellar Signed Message:\n" + message)`. Signing the unhashed bytes
 * yields a signature no wallet will ever match, so this delegates to the SDK
 * instead of reimplementing the prefix.
 */
export function verifySignedMessage(
  address: string,
  message: string,
  signatureBase64: string,
): boolean {
  const signature = Buffer.from(signatureBase64, 'base64')
  if (signature.length !== ED25519_SIGNATURE_BYTES) return false

  try {
    return Keypair.fromPublicKey(address).verifyMessage(message, signature)
  } catch {
    return false
  }
}

export function signMessage(keypair: Keypair, message: string): string {
  return Buffer.from(keypair.signMessage(message)).toString('base64')
}

/**
 * Cavos embedded wallets do not sign SEP-53. They sign
 * `"Cavos Signed Message:\n" + <byte length> + "\n" + message` with the
 * account's **control key**, so the verifier has to rebuild those exact bytes and
 * check them against that key rather than the account address.
 *
 * The length is a byte count, not a character count: Cavos prefixes the UTF-8
 * bytes it is about to sign, and a message with any non-ASCII character would
 * otherwise produce a different prefix and fail to verify.
 */
export const CAVOS_MESSAGE_PREFIX = 'Cavos Signed Message:\n'

export function cavosMessageBytes(message: string): Buffer {
  const body = Buffer.from(message, 'utf8')
  return Buffer.concat([
    Buffer.from(CAVOS_MESSAGE_PREFIX, 'utf8'),
    Buffer.from(String(body.length), 'utf8'),
    Buffer.from('\n', 'utf8'),
    body,
  ])
}

export function verifyCavosMessage(
  signer: string,
  message: string,
  signatureBase64: string,
): boolean {
  const signature = Buffer.from(signatureBase64, 'base64')
  if (signature.length !== ED25519_SIGNATURE_BYTES) return false

  try {
    // `verify` (not `verifyMessage`): these bytes are already the signed payload.
    return Keypair.fromPublicKey(signer).verify(cavosMessageBytes(message), signature)
  } catch {
    return false
  }
}
