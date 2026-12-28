export interface HttpConfig {
  /** Allowlist of browser origins. Empty means no cross-origin access at all. */
  corsOrigins: string[]
  /**
   * How far to trust `X-Forwarded-For`. `true` trusts every hop, which lets a
   * direct caller spoof their own IP and walk past per-IP rate limits.
   */
  trustProxy: boolean | number | string
}

export function defaultHttpConfig(env: NodeJS.ProcessEnv = process.env): HttpConfig {
  return { corsOrigins: [], trustProxy: resolveTrustProxy(env) }
}

export function loadHttpConfig(env: NodeJS.ProcessEnv = process.env): HttpConfig {
  return {
    corsOrigins: loadCorsOrigins(env),
    trustProxy: resolveTrustProxy(env),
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

/**
 * Behind Vercel the client address is one proxy hop away and that hop is not
 * loopback, so the loopback default would ignore `X-Forwarded-For` and every
 * caller would share one per-IP bucket. `TRUST_PROXY` still wins when it is
 * set explicitly.
 */
function resolveTrustProxy(env: NodeJS.ProcessEnv): boolean | number | string {
  const raw = env.TRUST_PROXY?.trim()
  if (raw !== undefined && raw !== '') return parseTrustProxy(raw)
  if (env.VERCEL === '1') return 1
  return 'loopback'
}

function parseTrustProxy(raw: string | undefined): boolean | number | string {
  const value = raw?.trim()
  if (value === undefined || value === '') return 'loopback'
  if (value === 'true') return true
  if (value === 'false') return false
  if (/^\d+$/.test(value)) return Number(value)
  return value
}
