export interface HttpConfig {
  /** Allowlist of browser origins. Empty means no cross-origin access at all. */
  corsOrigins: string[]
  /**
   * How far to trust `X-Forwarded-For`. `true` trusts every hop, which lets a
   * direct caller spoof their own IP and walk past per-IP rate limits.
   */
  trustProxy: boolean | number | string
}

export function defaultHttpConfig(): HttpConfig {
  return { corsOrigins: [], trustProxy: 'loopback' }
}

export function loadHttpConfig(env: NodeJS.ProcessEnv = process.env): HttpConfig {
  return {
    corsOrigins: loadCorsOrigins(env),
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
  }
}

/**
 * `AUTH_DOMAIN` is by definition the origin the client is served from, so it is
 * the natural default. `CORS_ORIGINS` overrides it when the browser and the API
 * do not share a domain.
 */
function loadCorsOrigins(env: NodeJS.ProcessEnv): string[] {
  const explicit = env.CORS_ORIGINS?.trim()
  if (explicit !== undefined && explicit !== '') {
    return explicit
      .split(',')
      .map((origin) => origin.trim())
      .filter((origin) => origin !== '')
  }

  const domain = env.AUTH_DOMAIN?.trim()
  if (domain === undefined || domain === '') return []
  return domain.includes('://') ? [domain] : [`https://${domain}`, `http://${domain}`]
}

function parseTrustProxy(raw: string | undefined): boolean | number | string {
  const value = raw?.trim()
  if (value === undefined || value === '') return 'loopback'
  if (value === 'true') return true
  if (value === 'false') return false
  if (/^\d+$/.test(value)) return Number(value)
  return value
}
