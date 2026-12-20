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

export interface AquaEnv {
  /**
   * Provider-fee collector contract. `null` turns Aquarius routing off, and the
   * swap screen falls back to the SDEX path payment, which cannot charge a fee.
   */
  collector: string | null
  /** Our cut of each Aquarius swap, in basis points of the output. */
  feeBps: number
}

export type SwapEnginePreference = 'best' | 'aquarius' | 'sdex'

export interface VaultEnv {
  /**
   * The yield vault contract, `C…`. `null` turns the Earn tab into an
   * explanation instead of a balance — better than a number that is not real.
   */
  address: string | null
  /** Soroban RPC, which is not Horizon: contract reads and writes need it. */
  rpcUrl: string
}

export interface AppEnv {
  apiUrl: string
  horizonUrl: string
  networkPassphrase: string
  usdc: StellarAsset
  vault: VaultEnv
  cavos: CavosEnv
  aqua: AquaEnv
  /**
   * Which engine the swap screen prefers. `best` compares both net outputs and
   * takes the larger; the other two pin one engine and fall back to the other
   * when it has no quote. Pinning is for demos — the quote shown is still real.
   */
  swapEngine: SwapEnginePreference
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

function validateContract(raw: string | undefined, name: string): string | null {
  const value = raw?.trim() ?? ''
  if (value === '') return null
  if (!/^C[A-Z2-7]{55}$/.test(value)) {
    throw new Error(`${name} is not a C... contract id: ${value}`)
  }
  return value
}

function validateCollector(raw: string | undefined): string | null {
  const value = raw?.trim() ?? ''
  if (value === '') return null
  if (!/^C[A-Z2-7]{55}$/.test(value)) {
    throw new Error(`NEXT_PUBLIC_AQUA_FEE_COLLECTOR is not a C... contract id: ${value}`)
  }
  return value
}

/**
 * 0 keeps Aquarius routing but takes no cut, which is what a demo of the route
 * alone needs. 200 bps is the ceiling because 2% is already far past anything a
 * swap screen would show; the collector's own cap is enforced on chain.
 */
function validateFeeBps(raw: string | undefined): number {
  const value = raw === undefined || raw.trim() === '' ? 30 : Number(raw.trim())
  if (!Number.isInteger(value) || value < 0 || value > 200) {
    throw new Error(`NEXT_PUBLIC_AQUA_FEE_BPS must be a whole number of basis points from 0 to 200, got ${raw}`)
  }
  return value
}

function validateEngine(raw: string | undefined): SwapEnginePreference {
  const value = raw?.trim() ?? ''
  if (value === '') return 'best'
  if (value === 'best' || value === 'aquarius' || value === 'sdex') return value
  throw new Error(`NEXT_PUBLIC_SWAP_ENGINE must be best, aquarius or sdex, got ${value}`)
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
  vault: {
    address: validateContract(process.env.NEXT_PUBLIC_VAULT_ADDRESS, 'NEXT_PUBLIC_VAULT_ADDRESS'),
    rpcUrl: validateUrl(
      'NEXT_PUBLIC_SOROBAN_RPC_URL',
      process.env.NEXT_PUBLIC_SOROBAN_RPC_URL,
      'https://soroban-testnet.stellar.org',
    ),
  },
  aqua: {
    collector: validateCollector(process.env.NEXT_PUBLIC_AQUA_FEE_COLLECTOR),
    feeBps: validateFeeBps(process.env.NEXT_PUBLIC_AQUA_FEE_BPS),
  },
  swapEngine: validateEngine(process.env.NEXT_PUBLIC_SWAP_ENGINE),
}
