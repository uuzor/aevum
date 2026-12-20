/**
 * What the app needs from a wallet, and nothing else.
 *
 * Two capabilities are load-bearing and both are Stellar-specific:
 *
 * 1. `signMessage` proves control of an address to the API. There are two
 *    schemes and they are not interchangeable, which is why the signature
 *    carries the scheme it used:
 *    - `sep53`: `sha256("Stellar Signed Message:\n" + message)`, signed by the
 *      account key. What a classic wallet produces.
 *    - `cavos`: `"Cavos Signed Message:\n<len>\n" + message`, signed by the
 *      account's **control key**, which may not be the account address. The API
 *      verifies against `publicKey` and then checks that key is a signer on the
 *      account.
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

export type ProofScheme = 'sep53' | 'cavos'

export interface SignedMessage {
  /** Base64 signature. */
  signature: string
  /** The key that produced it — the verifier needs it when it is not the account. */
  publicKey: string
  scheme: ProofScheme
}

export interface WalletAdapter {
  readonly id: string
  readonly name: string
  /**
   * The highest `ScValType` this signer can read back out of an envelope.
   * A signer that parses with an older Stellar XDR cannot sign a Soroban
   * footprint that carries a type it does not know, so the route has to avoid
   * building one. Undefined means "no limit I know of".
   */
  readonly maxScValType?: number
  connect(): Promise<WalletConnection>
  disconnect(): Promise<void>
  signMessage(message: string): Promise<SignedMessage>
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

export function toBase64(bytes: Uint8Array): string {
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

  signMessage(message: string): Promise<SignedMessage> {
    if (!this.connected) throw new WalletError('UNAVAILABLE', 'wallet is not connected')
    // The SDK applies the SEP-53 prefix; doing it by hand here would break verification.
    return Promise.resolve({
      signature: toBase64(this.keypair.signMessage(message)),
      publicKey: this.keypair.publicKey(),
      scheme: 'sep53',
    })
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
