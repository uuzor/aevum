export type GaianEnvironment = 'sandbox' | 'production'

export interface FystackConfig {
  baseUrl: string
  apiKey: string
  apiSecret: string
  workspaceId: string
  /** Demo conveniences only — request handlers always take an explicit wallet id. */
  walletId?: string
  stellarAddress?: string
}

export interface GaianConfig {
  environment: GaianEnvironment
  apiKey: string
  secretKey: string
  baseUrl?: string
}

export interface IntegrationsConfig {
  fystack: FystackConfig
  gaian: GaianConfig
}

export class ConfigError extends Error {
  readonly missing: string[]

  constructor(missing: string[]) {
    super(`missing required environment variables: ${missing.join(', ')}`)
    this.name = 'ConfigError'
    this.missing = missing
  }
}

/**
 * Reads and validates the whole integration surface at once so a misconfigured
 * deploy fails at boot with every missing key listed, not one at a time.
 */
export function loadIntegrationsConfig(env: NodeJS.ProcessEnv = process.env): IntegrationsConfig {
  const missing: string[] = []

  const read = (key: string): string => {
    const value = env[key]
    if (value === undefined || value.trim() === '') {
      missing.push(key)
      return ''
    }
    return value.trim()
  }

  const environment: GaianEnvironment = env.GAIAN_ENVIRONMENT === 'production' ? 'production' : 'sandbox'

  const fystack: FystackConfig = {
    baseUrl: read('FYSTACK_BASE_URL'),
    apiKey: read('FYSTACK_API_KEY'),
    apiSecret: read('FYSTACK_API_SECRET'),
    workspaceId: read('FYSTACK_WORKSPACE_ID'),
    ...optional('walletId', env.FYSTACK_WALLET_ID),
    ...optional('stellarAddress', env.FYSTACK_STELLAR_ADDRESS),
  }

  const gaian: GaianConfig = {
    environment,
    apiKey: read('GAIAN_API_KEY'),
    secretKey: read('GAIAN_SECRET_KEY'),
    ...optional(
      'baseUrl',
      environment === 'production' ? env.GAIAN_BASE_URL_PRODUCTION : env.GAIAN_BASE_URL_SANDBOX,
    ),
  }

  if (missing.length > 0) throw new ConfigError(missing)

  return { fystack, gaian }
}

function optional<K extends string>(key: K, value: string | undefined): Partial<Record<K, string>> {
  if (value === undefined || value.trim() === '') return {}
  return { [key]: value.trim() } as Partial<Record<K, string>>
}
