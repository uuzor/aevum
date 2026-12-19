import type { AssetRef } from './account'
import type { StellarNetwork } from '../network'

/**
 * An asset code is not an identity. Anyone can issue an asset called USDC or
 * EURC, and on mainnet dozens have: fifty different "EURC" issuers exist, and
 * the one with the most trustlines (12,819, `mykobo.co`) is not Circle's.
 *
 * What decides whether a token is the thing it claims to be is the issuer
 * account plus the domain that account publishes in its `stellar.toml`. So
 * that pair is the only thing this table matches on, and everything else is
 * shown as unverified rather than as the name it borrowed.
 *
 * Every `proof: 'toml'` entry was read back from the issuer's own domain: the
 * account's `home_domain`, then the `[[CURRENCIES]]` block on that domain's
 * toml, which must name both the code and the issuer address. Circle's EURC is
 * the case that shows why the check is worth the trouble — circle.com names
 * `GDHU6WRG…`, not the issuer most wallets copy.
 *
 * `proof: 'known'` means the issuer is documented but its toml does not list
 * the asset, so the claim rests on the domain naming the account at all. There
 * is exactly one of those: testnet USDC. `centre.io`'s toml lists Circle's
 * mainnet account, not the testnet one every testnet wallet uses.
 */
export type AssetKind = 'native' | 'stablecoin' | 'fund' | 'token' | 'other'

interface VerifiedAsset {
  code: string
  issuer: string
  name: string
  domain: string
  network: StellarNetwork
  kind: Exclude<AssetKind, 'native' | 'other'>
  proof: 'toml' | 'known'
  /** Local path under /public, taken from the logo the issuer publishes in its toml. */
  logo?: string
}

export const VERIFIED_ASSETS: readonly VerifiedAsset[] = [
  {
    code: 'USDC',
    issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
    name: 'USD Coin',
    domain: 'circle.com',
    network: 'mainnet',
    kind: 'stablecoin',
    proof: 'toml',
    logo: '/tokens/usdc.svg',
  },
  {
    code: 'EURC',
    issuer: 'GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2',
    name: 'Euro Coin',
    domain: 'circle.com',
    network: 'mainnet',
    kind: 'stablecoin',
    proof: 'toml',
    logo: '/tokens/eurc.png',
  },
  {
    code: 'PYUSD',
    issuer: 'GDQE7IXJ4HUHV6RQHIUPRJSEZE4DRS5WY577O2FY6YQ5LVWZ7JZTU2V5',
    name: 'PayPal USD',
    domain: 'token-metadata.paxos.com',
    network: 'mainnet',
    kind: 'stablecoin',
    proof: 'toml',
  },
  {
    // MoneyGram's stablecoin, issued by Bridge. Verified in its toml, but no
    // DEX path prices it yet, so its row shows a balance and no quote.
    code: 'MGUSD',
    issuer: 'GAIUGZZZSL47BKH27SUDZESZELFJDPE2UM52RACOSFJ7BIVBGKUEJSUZ',
    name: 'MoneyGram USD',
    domain: 'mgusd.moneygram.com',
    network: 'mainnet',
    kind: 'stablecoin',
    proof: 'toml',
  },
  {
    code: 'AQUA',
    issuer: 'GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA',
    name: 'Aqua',
    domain: 'aqua.network',
    network: 'mainnet',
    kind: 'token',
    proof: 'toml',
    logo: '/tokens/aqua.png',
  },
  {
    code: 'GYEN',
    issuer: 'GDF6VOEGRWLOZ64PQQGKD2IYWA22RLT37GJKS2EJXZHT2VLAGWLC5TOB',
    name: 'GYEN',
    domain: 'stablecoin.z.com',
    network: 'mainnet',
    kind: 'stablecoin',
    proof: 'toml',
    logo: '/tokens/gyen.png',
  },
  {
    code: 'AUDD',
    issuer: 'GDC7X2MXTYSAKUUGAIQ7J7RPEIM7GXSAIWFYWWH4GLNFECQVJJLB2EEU',
    name: 'AUDD',
    domain: 'audd.digital',
    network: 'mainnet',
    kind: 'stablecoin',
    proof: 'toml',
    logo: '/tokens/audd.png',
  },
  {
    code: 'USDY',
    issuer: 'GAJMPX5NBOG6TQFPQGRABJEEB2YE7RFRLUKJDZAZGAD5GFX4J7TADAZ6',
    name: 'Ondo US Dollar Yield',
    domain: 'ondo.finance',
    network: 'mainnet',
    kind: 'fund',
    proof: 'toml',
    logo: '/tokens/usdy.png',
  },
  {
    // Etherfuse issues all three sovereign-debt bonds from one account, and its
    // toml names each of them. Priced here against USDC through the DEX, so the
    // row is a real rate: CETES ~$0.06, USTRY ~$1.08, TESOURO ~$0.23 on
    // 2026-12-16. EUROB is left out on purpose: its quote implies ~$0.03 a unit,
    // which is not a credible price for a euro bond fund.
    code: 'CETES',
    issuer: 'GCRYUGD5NVARGXT56XEZI5CIFCQETYHAPQQTHO2O3IQZTHDH4LATMYWC',
    name: 'Etherfuse CETES',
    domain: 'etherfuse.com',
    network: 'mainnet',
    kind: 'fund',
    proof: 'toml',
  },
  {
    code: 'USTRY',
    issuer: 'GCRYUGD5NVARGXT56XEZI5CIFCQETYHAPQQTHO2O3IQZTHDH4LATMYWC',
    name: 'Etherfuse USTRY',
    domain: 'etherfuse.com',
    network: 'mainnet',
    kind: 'fund',
    proof: 'toml',
  },
  {
    code: 'TESOURO',
    issuer: 'GCRYUGD5NVARGXT56XEZI5CIFCQETYHAPQQTHO2O3IQZTHDH4LATMYWC',
    name: 'Etherfuse TESOURO',
    domain: 'etherfuse.com',
    network: 'mainnet',
    kind: 'fund',
    proof: 'toml',
  },
  {
    // Franklin publishes no logo for this one, so it keeps its letter disc.
    code: 'BENJI',
    issuer: 'GBHNGLLIE3KWGKCHIKMHJ5HVZHYIK7WTBE4QF5PLAKL4CJGSEU7HZIW5',
    name: 'Franklin OnChain U.S. Government Money Fund',
    domain: 'www.franklintempleton.com',
    network: 'mainnet',
    kind: 'fund',
    proof: 'toml',
  },
  {
    code: 'USDC',
    issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    name: 'USD Coin',
    domain: 'centre.io',
    network: 'testnet',
    kind: 'stablecoin',
    proof: 'known',
    logo: '/tokens/usdc.svg',
  },
]

export interface AssetIdentity {
  name: string
  kind: AssetKind
  /** The domain that vouches for the issuer, or null when nothing does. */
  domain: string | null
  verified: boolean
  proof: 'toml' | 'known' | null
  logo: string | null
}

export function identify(asset: AssetRef | null): AssetIdentity {
  if (asset === null) {
    return {
      name: 'Stellar',
      kind: 'native',
      domain: 'stellar.org',
      verified: true,
      proof: 'toml',
      logo: null,
    }
  }
  const match = VERIFIED_ASSETS.find((entry) => entry.code === asset.code && entry.issuer === asset.issuer)
  if (match === undefined) {
    return { name: asset.code, kind: 'other', domain: null, verified: false, proof: null, logo: null }
  }
  return {
    name: match.name,
    kind: match.kind,
    domain: match.domain,
    verified: true,
    proof: match.proof,
    logo: match.logo ?? null,
  }
}

/** What can be offered on a network without the user pasting anything. */
export function verifiedOn(network: StellarNetwork): readonly VerifiedAsset[] {
  return VERIFIED_ASSETS.filter((entry) => entry.network === network)
}
