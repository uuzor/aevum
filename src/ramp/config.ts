export interface RampConfig {
  /**
   * Where Didit sends the browser after the hosted KYC session. This is a
   * client route, not an API route: it is a redirect target, not a callback we
   * receive. Nothing is posted to it, so it must not be treated as a source of
   * truth about the outcome.
   */
  kycCallbackUrl: string
}

export function loadRampConfig(env: NodeJS.ProcessEnv = process.env): RampConfig {
  const explicit = env.RAMP_KYC_CALLBACK_URL?.trim()
  const domain = env.AUTH_DOMAIN?.trim()

  const raw = explicit !== undefined && explicit !== '' ? explicit : deriveFromDomain(domain)

  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error(`RAMP_KYC_CALLBACK_URL is not a valid URL: ${raw}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`RAMP_KYC_CALLBACK_URL must be http(s), got: ${parsed.protocol}`)
  }

  return { kycCallbackUrl: parsed.toString() }
}

function deriveFromDomain(domain: string | undefined): string {
  if (domain === undefined || domain === '') {
    throw new Error('set RAMP_KYC_CALLBACK_URL (or AUTH_DOMAIN to derive it)')
  }
  const local = domain.startsWith('localhost') || domain.startsWith('127.0.0.1')
  return `${local ? 'http' : 'https'}://${domain}/ramp/kyc/return`
}
