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
