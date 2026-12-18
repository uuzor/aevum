/**
 * Public configuration, validated once at import.
 *
 * Every `process.env.NEXT_PUBLIC_*` below is written out literally and on
 * purpose. Next inlines those references at build time; `process.env[name]`
 * with a variable name is not statically analysable, stays `undefined` in the
 * browser, and silently falls back to the default. That failure looks like
 * "the config is ignored", not like an error, so it is worth the repetition.
 */
export interface StellarAsset {
  code: string
  issuer: string
}

export interface CavosEnv {
  /** Public app id from the Cavos dashboard. `null` disables the adapter. */
  appId: string | null
  /** HKDF salt for the account key. Never change it once users have connected. */
  appSalt: string
  network: 'testnet' | 'mainnet'
}

export interface AppEnv {
  apiUrl: string
  horizonUrl: string
  networkPassphrase: string
  usdc: StellarAsset
  cavos: CavosEnv
}

const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015'

function validateUrl(name: string, raw: string | undefined, fallback: string): string {
  const value = raw === undefined || raw.trim() === '' ? fallback : raw.trim()
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new Error(`${name} is not a valid URL: ${value}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${name} must be http(s), got ${parsed.protocol}`)
  }
  // A trailing slash would double up when a path is appended.
  return parsed.toString().replace(/\/+$/, '')
}

function validateAsset(code: string | undefined, issuer: string | undefined): StellarAsset {
  const resolvedIssuer = issuer?.trim() ?? ''
  if (resolvedIssuer === '') {
    throw new Error('set NEXT_PUBLIC_USDC_ISSUER (the testnet issuer, G...)')
  }
  if (!/^G[A-Z2-7]{55}$/.test(resolvedIssuer)) {
    throw new Error(`NEXT_PUBLIC_USDC_ISSUER is not a G... address: ${resolvedIssuer}`)
  }
  return { code: code?.trim() || 'USDC', issuer: resolvedIssuer }
}

export const env: AppEnv = {
  // The API is a separate service, so same-origin is never right here.
  apiUrl: validateUrl('NEXT_PUBLIC_API_URL', process.env.NEXT_PUBLIC_API_URL, 'http://localhost:3001'),
  horizonUrl: validateUrl(
    'NEXT_PUBLIC_HORIZON_URL',
    process.env.NEXT_PUBLIC_HORIZON_URL,
    'https://horizon-testnet.stellar.org',
  ),
  networkPassphrase: process.env.NEXT_PUBLIC_NETWORK_PASSPHRASE?.trim() || TESTNET_PASSPHRASE,
  usdc: validateAsset(process.env.NEXT_PUBLIC_USDC_CODE, process.env.NEXT_PUBLIC_USDC_ISSUER),
  cavos: {
    appId: process.env.NEXT_PUBLIC_CAVOS_APP_ID?.trim() || null,
    appSalt: process.env.NEXT_PUBLIC_CAVOS_APP_SALT?.trim() || 'aevum-pay',
    network: process.env.NEXT_PUBLIC_CAVOS_NETWORK?.trim() === 'mainnet' ? 'mainnet' : 'testnet',
  },
}
