import { Horizon } from '@stellar/stellar-sdk'

let cached: Horizon.Server | null = null

function horizon(): Horizon.Server {
  if (cached === null) {
    // Testnet unless told otherwise: this is a key-lookup, not a settlement path,
    // and a wrong network simply reports "not a signer" rather than moving funds.
    const url = process.env.STELLAR_HORIZON_URL?.trim() || 'https://horizon-testnet.stellar.org'
    cached = new Horizon.Server(url, { allowHttp: url.startsWith('http://') })
  }
  return cached
}

/**
 * Whether `signer` may act for `address`.
 *
 * An embedded wallet's account and its signing key can be different addresses:
 * Cavos signs with a control key that is a weight-bearing signer on the account.
 * Accepting a signature without this check would let anyone sign with their own
 * key and then claim somebody else's address, so the binding is the point.
 *
 * Fails closed: if Horizon cannot answer, the signer is not trusted.
 */
export async function isAuthorizedSigner(address: string, signer: string): Promise<boolean> {
  if (address === signer) return true

  try {
    const account = await horizon().accounts().accountId(address).call()
    return (account.signers ?? []).some(
      (candidate) => candidate.key === signer && Number(candidate.weight) > 0,
    )
  } catch {
    return false
  }
}
