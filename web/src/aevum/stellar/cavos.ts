/**
 * Cavos adapter.
 *
 * Cavos has no public npm package, and `CAVOS_API_KEY` is a server-side secret
 * (it is in the API's `.env`). So the browser never holds the key: this adapter
 * talks to a `CavosPort` — the three capabilities we actually need — and the
 * port is satisfied either by Cavos' own browser SDK or by a backend route that
 * proxies to their API. That choice stays in one place.
 *
 * The port contract is deliberately tiny, and one clause in it is not optional:
 * `signMessage` must produce a **SEP-53** signature. `/auth/verify` checks with
 * `Keypair.verifyMessage`, which hashes `"Stellar Signed Message:\n" + message`
 * before verifying. A wallet that signs raw bytes connects fine and then fails
 * every sign-in.
 */
import { WalletError, type WalletAdapter, type WalletConnection } from './wallet'

export interface CavosPort {
  /** Opens the Cavos flow and resolves with the user's Stellar address (G...). */
  connect(): Promise<WalletConnection>
  disconnect(): Promise<void>
  /** Base64 SEP-53 signature over the exact challenge message. */
  signMessage(message: string): Promise<string>
  /** Base64 signed envelope. The key never leaves the wallet. */
  signTransaction(xdr: string, options: { networkPassphrase: string }): Promise<string>
}

export interface CavosAdapterOptions {
  port: CavosPort
  networkPassphrase: string
}

export class CavosWalletAdapter implements WalletAdapter {
  readonly id = 'cavos'
  readonly name = 'Cavos'

  private readonly port: CavosPort
  private readonly networkPassphrase: string
  private address: string | null = null

  constructor(options: CavosAdapterOptions) {
    this.port = options.port
    this.networkPassphrase = options.networkPassphrase
  }

  async connect(): Promise<WalletConnection> {
    const connection = await this.port.connect()
    if (!/^G[A-Z2-7]{55}$/.test(connection.address)) {
      throw new WalletError('UNSUPPORTED', `Cavos returned a non-Stellar address: ${connection.address}`)
    }
    this.address = connection.address
    return connection
  }

  async disconnect(): Promise<void> {
    this.address = null
    await this.port.disconnect()
  }

  async signMessage(message: string): Promise<string> {
    if (this.address === null) throw new WalletError('UNAVAILABLE', 'wallet is not connected')
    return this.port.signMessage(message)
  }

  async signTransaction(xdr: string): Promise<string> {
    if (this.address === null) throw new WalletError('UNAVAILABLE', 'wallet is not connected')
    return this.port.signTransaction(xdr, { networkPassphrase: this.networkPassphrase })
  }
}
