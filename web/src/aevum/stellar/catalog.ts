import type { AssetRef } from './account'
import type { StellarNetwork } from '../network'

/**
 * An asset code is not an identity. Anyone can issue an asset called USDC or
 * EURC, and on mainnet dozens have: fifty different "EURC" issuers exist, most
 * of them names like `circle-assets.com` or `goldmansachs.ripplebank.si`.
 *
 * What decides whether a token is the thing it claims to be is the issuer
 * account plus the domain that account publishes in its `stellar.toml`. So
 * that pair is the only thing this table matches on, and everything else is
 * shown as unverified rather than as the name it borrowed.
 *
 * Each entry was read back from Horizon: the issuer's `home_domain`, then the
 * `ORG_NAME` and `[[CURRENCIES]]` block on that domain's toml.
 */
export type AssetKind = 'native' | 'stablecoin' | 'fund' | 'other'

interface VerifiedAsset {
  code: string
  issuer: string
  name: string
  domain: string
  network: StellarNetwork
  kind: Exclude<AssetKind, 'native' | 'other'>
}

export const VERIFIED_ASSETS: readonly VerifiedAsset[] = [
  // Circle publishes the same issuer account for both codes on mainnet.
  {
    code: 'USDC',
    issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
    name: 'USD Coin',
    domain: 'circle.com',
    network: 'mainnet',
    kind: 'stablecoin',
  },
  {
    code: 'EURC',
    issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
    name: 'Euro Coin',
    domain: 'circle.com',
    network: 'mainnet',
    kind: 'stablecoin',
  },
  // Testnet USDC is still issued under Centre, which is what its toml says.
  {
    code: 'USDC',
    issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    name: 'USD Coin',
    domain: 'centre.io',
    network: 'testnet',
    kind: 'stablecoin',
  },
  {
    code: 'BENJI',
    issuer: 'GBHNGLLIE3KWGKCHIKMHJ5HVZHYIK7WTBE4QF5PLAKL4CJGSEU7HZIW5',
    name: 'Franklin OnChain U.S. Government Money Fund',
    domain: 'www.franklintempleton.com',
    network: 'mainnet',
    kind: 'fund',
  },
  {
    code: 'USDY',
    issuer: 'GAJMPX5NBOG6TQFPQGRABJEEB2YE7RFRLUKJDZAZGAD5GFX4J7TADAZ6',
    name: 'Ondo US Dollar Yield',
    domain: 'ondo.finance',
    network: 'mainnet',
    kind: 'fund',
  },
]

export interface AssetIdentity {
  name: string
  kind: AssetKind
  /** The domain that vouches for the issuer, or null when nothing does. */
  domain: string | null
  verified: boolean
}

/** What can be offered on a network without the user pasting anything. */
export function verifiedOn(network: StellarNetwork): readonly VerifiedAsset[] {
  return VERIFIED_ASSETS.filter((entry) => entry.network === network)
}

export function identify(asset: AssetRef | null): AssetIdentity {
  if (asset === null) {
    return { name: 'Stellar', kind: 'native', domain: 'stellar.org', verified: true }
  }
  const match = VERIFIED_ASSETS.find((entry) => entry.code === asset.code && entry.issuer === asset.issuer)
  if (match === undefined) {
    return { name: asset.code, kind: 'other', domain: null, verified: false }
  }
  return { name: match.name, kind: match.kind, domain: match.domain, verified: true }
}
