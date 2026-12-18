/**
 * Cavos adapter — an embedded wallet, not a browser extension.
 *
 * The key is derived from the user's identity and lives on their device, wrapped
 * by the Cavos vault; `CAVOS_API_KEY` never reaches the browser, and the client
 * only needs the public app id.
 *
 * Two facts from the kit decide this file:
 *
 * 1. `signMessage` signs `"Cavos Signed Message:\n<byte length>\n" + message`
 *    with the account's **control key**, which is not necessarily the account
 *    address. The signature is returned with that key so the API can verify it
 *    and then check the key is a signer on the account.
 * 2. `signXdr` signs the transaction hash of an envelope we built, which is
 *    exactly what a ramp deposit or any other server-built transaction needs.
 */
import type { CavosStellar } from '@cavos/kit'
import { env } from '../env'
import { currentNetwork } from '../network'
import {
  toBase64,
  WalletError,
  type SignedMessage,
  type WalletAdapter,
  type WalletConnection,
} from './wallet'

export interface CavosIdentity {
  userId: string
  email?: string
}

export interface CavosAdapterOptions {
  appId: string
  appSalt: string
  network: 'testnet' | 'mainnet'
  identity: CavosIdentity
}

export class CavosWalletAdapter implements WalletAdapter {
  readonly id = 'cavos'
  readonly name = 'Cavos'

  private readonly options: CavosAdapterOptions
  private wallet: CavosStellar | null = null

  constructor(options: CavosAdapterOptions) {
    this.options = options
  }

  async connect(): Promise<WalletConnection> {
    // Loaded on demand: the kit also carries Starknet and Solana adapters, and
    // none of that belongs in the first paint of a payments screen.
    const { Cavos } = await import('@cavos/kit')

    const session = await Cavos.connect({
      chains: ['stellar'],
      defaultChain: 'stellar',
      network: this.options.network,
      appSalt: this.options.appSalt,
      identity: this.options.identity,
      appId: this.options.appId,
    })

    const wallet = session.wallet('stellar')
    if (wallet.chain !== 'stellar') {
      throw new WalletError('UNSUPPORTED', 'Cavos returned a non-Stellar wallet')
    }

    this.wallet = wallet
    return { address: wallet.address }
  }

  async disconnect(): Promise<void> {
    // There is no session object to close: dropping the reference means the next
    // connect re-runs the vault flow, which is the sign-out the user expects.
    this.wallet = null
  }

  async signMessage(message: string): Promise<SignedMessage> {
    const result = await this.require().signMessage(message)
    if (result.curve !== 'ed25519') {
      throw new WalletError('UNSUPPORTED', `Cavos signed with ${result.curve}, expected ed25519`)
    }
    return {
      signature: toBase64(result.signature),
      publicKey: result.publicKey,
      scheme: 'cavos',
    }
  }

  async signTransaction(xdr: string): Promise<string> {
    return this.require().signXdr(xdr)
  }

  private require(): CavosStellar {
    if (this.wallet === null) throw new WalletError('UNAVAILABLE', 'wallet is not connected')
    return this.wallet
  }
}

/** `null` when no app id is configured: there is nothing to connect to yet. */
export function createCavosAdapter(identity: CavosIdentity): CavosWalletAdapter | null {
  if (env.cavos.appId === null) return null
  return new CavosWalletAdapter({
    appId: env.cavos.appId,
    appSalt: env.cavos.appSalt,
    network: currentNetwork(),
    identity,
  })
}
