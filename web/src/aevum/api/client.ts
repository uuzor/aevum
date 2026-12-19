/**
 * The transport. One place that knows how the API speaks: bearer tokens, the
 * `{ error: { code, message, details } }` envelope, and idempotency keys.
 *
 * Routes never see a `fetch` call and never build a URL.
 */
export interface ApiErrorEnvelope {
  error: { code: string; message: string; details?: unknown }
}

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly details: unknown

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.details = details
  }
}

/** 401 specifically, because the only sane response is to sign in again. */
export class UnauthorizedError extends ApiError {
  constructor(message = 'session expired') {
    super(401, 'UNAUTHORIZED', message)
    this.name = 'UnauthorizedError'
  }
}

export type Query = Record<string, string | number | boolean | undefined>

export interface RequestOptions {
  body?: unknown
  query?: Query
  idempotencyKey?: string
  signal?: AbortSignal
}

export interface ApiClientOptions {
  baseUrl: string
  /** Read per request so a refreshed token is picked up without rebuilding the client. */
  getToken?: () => string | null
  /**
   * Read per request, for the same reason: the network can change while this
   * client lives, and every request has to name the one it means.
   */
  getNetwork?: () => string | null
  fetchImpl?: typeof fetch
}

export class ApiClient {
  private readonly baseUrl: string
  private readonly getToken: () => string | null
  private readonly getNetwork: () => string | null
  private readonly fetchImpl: typeof fetch

  constructor(options: ApiClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '')
    this.getToken = options.getToken ?? (() => null)
    this.getNetwork = options.getNetwork ?? (() => null)
    // Bound: `fetch` is a method of Window in the browser and throws
    // "Illegal invocation" when called as a plain property of another object.
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis)
  }

  get<T>(path: string, options: RequestOptions = {}): Promise<T> {
    return this.request<T>('GET', path, options)
  }

  post<T>(path: string, options: RequestOptions = {}): Promise<T> {
    return this.request<T>('POST', path, options)
  }

  put<T>(path: string, options: RequestOptions = {}): Promise<T> {
    return this.request<T>('PUT', path, options)
  }

  delete<T>(path: string, options: RequestOptions = {}): Promise<T> {
    return this.request<T>('DELETE', path, options)
  }

  private async request<T>(method: string, path: string, options: RequestOptions): Promise<T> {
    const url = new URL(`${this.baseUrl}${path}`)
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value))
    }

    const headers: Record<string, string> = { accept: 'application/json' }
    const token = this.getToken()
    if (token !== null && token !== '') headers.authorization = `Bearer ${token}`
    if (options.body !== undefined) headers['content-type'] = 'application/json'
    if (options.idempotencyKey !== undefined) headers['idempotency-key'] = options.idempotencyKey
    const network = this.getNetwork()
    if (network !== null && network !== '') headers['x-aevum-network'] = network

    let response: Response
    try {
      response = await this.fetchImpl(url, {
        method,
        headers,
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      })
    } catch (error) {
      // A network failure is not an API answer, and must not be read as one.
      throw new ApiError(0, 'NETWORK_ERROR', error instanceof Error ? error.message : 'network request failed')
    }

    if (response.status === 204) return undefined as T

    const text = await response.text()
    const payload: unknown = text === '' ? null : safeJson(text)

    if (response.ok) return payload as T

    if (response.status === 401) {
      const message = envelopeMessage(payload) ?? 'session expired'
      throw new UnauthorizedError(message)
    }

    if (payload !== null && typeof payload === 'object' && 'error' in payload) {
      const { error } = payload as ApiErrorEnvelope
      throw new ApiError(response.status, error.code, error.message, error.details)
    }

    throw new ApiError(response.status, `HTTP_${response.status}`, `request failed with ${response.status}`)
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function envelopeMessage(payload: unknown): string | undefined {
  if (payload !== null && typeof payload === 'object' && 'error' in payload) {
    const { error } = payload as ApiErrorEnvelope
    return typeof error?.message === 'string' ? error.message : undefined
  }
  return undefined
}

/** For `POST /ramp/orders` and `POST /wallets/:id/withdraw`, which require one. */
export function newIdempotencyKey(): string {
  return crypto.randomUUID()
}
