/**
 * What the app needs from a wallet, and nothing else.
 *
 * Two capabilities are load-bearing and both are Stellar-specific:
 *
 * 1. `signMessage` must be **SEP-53**: the signature covers
 *    `sha256("Stellar Signed Message:\n" + message)`. The API verifies with
 *    `Keypair.verifyMessage`, so a wallet that signs raw bytes authenticates
 *    nobody. This is the first thing to check in any adapter.
 * 2. `signTransaction` signs an envelope the server built, without the key ever
 *    leaving the wallet.
 *
 * Adapters are swappable on purpose: Cavos for real users, a keypair for tests
 * and Node scripts.
 */
import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk'

export interface WalletConnection {
  address: string
}

export interface WalletAdapter {
  readonly id: string
  readonly name: string
  connect(): Promise<WalletConnection>
  disconnect(): Promise<void>
  /** Base64 SEP-53 signature over `message`. */
  signMessage(message: string): Promise<string>
  /** Base64 signed envelope for an unsigned XDR. */
  signTransaction(xdr: string): Promise<string>
}

export type WalletErrorCode = 'REJECTED' | 'UNAVAILABLE' | 'UNSUPPORTED'

export class WalletError extends Error {
  readonly code: WalletErrorCode

  constructor(code: WalletErrorCode, message: string) {
    super(message)
    this.name = 'WalletError'
    this.code = code
  }
}

function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

/**
 * A local keypair, for tests, scripts and local development. Never ship a
 * secret to the browser; this exists so the signing paths can be exercised
 * without a wallet extension.
 */
export class KeypairWalletAdapter implements WalletAdapter {
  readonly id = 'keypair'
  readonly name = 'Local keypair'

  private readonly keypair: Keypair
  private readonly networkPassphrase: string
  private connected = false

  constructor(secret: string, networkPassphrase: string) {
    this.keypair = Keypair.fromSecret(secret)
    this.networkPassphrase = networkPassphrase
  }

  connect(): Promise<WalletConnection> {
    this.connected = true
    return Promise.resolve({ address: this.keypair.publicKey() })
  }

  disconnect(): Promise<void> {
    this.connected = false
    return Promise.resolve()
  }

  signMessage(message: string): Promise<string> {
    if (!this.connected) throw new WalletError('UNAVAILABLE', 'wallet is not connected')
    // The SDK applies the SEP-53 prefix; doing it by hand here would break verification.
    return Promise.resolve(toBase64(this.keypair.signMessage(message)))
  }

  signTransaction(xdr: string): Promise<string> {
    if (!this.connected) throw new WalletError('UNAVAILABLE', 'wallet is not connected')
    const transaction = TransactionBuilder.fromXDR(xdr, this.networkPassphrase)
    if ('innerTransaction' in transaction) {
      throw new WalletError('UNSUPPORTED', 'fee-bump envelopes are not supported')
    }
    transaction.sign(this.keypair)
    return Promise.resolve(transaction.toEnvelope().toXDR('base64'))
  }
}
