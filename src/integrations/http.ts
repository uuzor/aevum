/**
 * Both vendors sit behind Cloudflare, which rejects the default Node
 * user-agent with `403 code 1010`. Every outbound request has to look like a
 * browser, including the SDK's.
 */
export const BROWSER_USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

export interface SendOptions {
  timeoutMs?: number
  /**
   * Retries only make sense when the request is safe to replay. Signed
   * Fystack requests are not: each signature is single-use, so a replayed
   * body fails authentication rather than repeating the action.
   */
  retries?: number
  fetch?: typeof fetch
}

export interface HttpResult {
  status: number
  body: unknown
}

const DEFAULT_TIMEOUT_MS = 20_000

export async function send(
  url: string,
  build: () => RequestInit,
  options: SendOptions = {},
): Promise<HttpResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const retries = options.retries ?? 0
  const doFetch = options.fetch ?? fetch

  let lastError: unknown

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (attempt > 0) {
      await delay(200 * 2 ** (attempt - 1) + Math.random() * 100)
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)

    try {
      // Rebuilt per attempt so signatures and timestamps stay valid.
      const response = await doFetch(url, { ...build(), signal: controller.signal })
      const body = parseJson(await response.text())

      if (attempt < retries && (response.status === 429 || response.status >= 500)) {
        lastError = new Error(`upstream returned ${response.status}`)
        continue
      }

      return { status: response.status, body }
    } catch (error) {
      lastError = error
      if (attempt === retries) throw error
    } finally {
      clearTimeout(timer)
    }
  }

  throw lastError
}

function parseJson(text: string): unknown {
  if (text.length === 0) return undefined
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
