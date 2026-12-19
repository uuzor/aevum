export interface AuthConfig {
  /** Bound into every signed message, so a signature harvested on another site is useless here. */
  domain: string
  issuer: string
  jwtSecret: string
  tokenTtlSeconds: number
  sessionTtlSeconds: number
  nonceTtlSeconds: number
}

const MIN_SECRET_LENGTH = 32

export function loadAuthConfig(env: NodeJS.ProcessEnv = process.env): AuthConfig {
  const missing: string[] = []

  const required = (key: string): string => {
    const value = env[key]?.trim()
    if (value === undefined || value === '') {
      missing.push(key)
      return ''
    }
    return value
  }

  const domain = required('AUTH_DOMAIN')
  const jwtSecret = required('JWT_SECRET')
  if (missing.length > 0) {
    throw new Error(`missing required environment variable(s): ${missing.join(', ')}`)
  }
  if (jwtSecret.length < MIN_SECRET_LENGTH) {
    throw new Error(`JWT_SECRET must be at least ${MIN_SECRET_LENGTH} characters`)
  }

  return {
    domain,
    issuer: env.AUTH_ISSUER?.trim() || 'aether-rails',
    jwtSecret,
    tokenTtlSeconds: positiveInt(env.AUTH_TOKEN_TTL_SECONDS, 15 * 60, 'AUTH_TOKEN_TTL_SECONDS'),
    sessionTtlSeconds: positiveInt(
      env.AUTH_SESSION_TTL_SECONDS,
      7 * 24 * 60 * 60,
      'AUTH_SESSION_TTL_SECONDS',
    ),
    nonceTtlSeconds: positiveInt(env.AUTH_NONCE_TTL_SECONDS, 5 * 60, 'AUTH_NONCE_TTL_SECONDS'),
  }
}

function positiveInt(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw.trim() === '') return fallback
  const value = Number(raw)
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer, got: ${raw}`)
  }
  return value
}
