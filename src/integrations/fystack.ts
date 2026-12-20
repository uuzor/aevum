import { createHmac } from 'node:crypto'
import { BROWSER_USER_AGENT, send } from './http.ts'
import { IntegrationError } from './errors.ts'

export interface FystackClientOptions {
  baseUrl: string
  apiKey: string
  apiSecret: string
  workspaceId: string
  timeoutMs?: number
  fetch?: typeof fetch
}

export interface FystackDepositAddress {
  asset_id: string
  address: string
  qr_code: string
}

export interface FystackWorkspaceBalance {
  symbol: string
  total_balance: string
  total_value_usd: string
  total_wallet_count: number
  networks: Array<{
    asset_id: string
    asset_name: string
    asset_logo: string
    network_id: string
    network_name: string
    network_logo: string
    balance: string
    wallet_count: number
  }>
}

export interface FystackWalletSummary {
  id: string
  name: string
  role?: string
  wallet_type?: string
  value_usd?: string
  top_assets?: Array<{ symbol: string; logo_url?: string }>
  wallet_purpose?: string
  disabled?: boolean
}

export interface FystackBalance {
  asset_id: string
  asset_name?: string
  symbol: string
  network_code: string
  network_id?: string
  available_balance: string
  balance?: string
  on_hold?: string
  price_usd?: string
  value_usd?: string
  wallet_id?: string
}

export interface FystackTransaction {
  id: string
  tx_hash?: string | null
  status?: string
  block_number?: number
  tx_fee?: string
  from_address?: string
  to_address?: string
  amount?: string
  request_origin?: { kind?: string; label?: string; ref?: string }
}

export type FystackWithdrawalStatus =
  | 'PENDING_APPROVAL'
  | 'APPROVED'
  | 'EXECUTED'
  | 'SUCCESS'
  | 'FAILED'
  | 'CANCELLED'

export interface FystackWithdrawal {
  id: string
  wallet_id: string
  asset_id: string
  amount: string
  recipient_address: string
  status: FystackWithdrawalStatus
  approval_threshold?: number
  transaction_id?: string | null
  /** On-chain hash lives here, not on the withdrawal itself. */
  transaction?: FystackTransaction | null
  withdrawal_approvals?: unknown[]
  error_reason?: string | null
  request_origin?: { kind?: string; label?: string; ref?: string }
  created_at?: string
  updated_at?: string
}

export interface WithdrawalInput {
  assetId: string
  /** Decimal string in whole units of the asset. */
  amount: string
  recipientAddress: string
}

export interface WithdrawalSubmission {
  withdrawal: FystackWithdrawal
  /**
   * True when a policy `ALLOW` rule cleared the request, so no human will ever
   * be asked. This — not `withdrawal.status` — is the signal to trust: the
   * creation response reports `PENDING_APPROVAL` even for bypassed withdrawals.
   */
  policyBypassed: boolean
  autoApproved: boolean
}

export interface FystackPolicyRule {
  id: string
  trigger_action: string
  condition: string
  effect: 'ALLOW' | 'DENY'
  is_enabled: boolean
  description?: string
}

export interface FystackPolicy {
  id: string
  name: string
  description?: string
  status: 'pending' | 'active' | 'disabled'
  version: number
  /** Absent on a policy that is still pending its first approval. */
  wallet_ids?: string[]
  approval_group_id: string
  /** Absent on a policy that is still pending its first approval. */
  rules?: FystackPolicyRule[]
  can_modify?: boolean
}

export interface PolicyMutation {
  /** Every policy write — including attaching to a wallet — is approval-gated. */
  pendingApproval: boolean
  status: string
}

export interface PolicyCreation extends PolicyMutation {
  policyId: string
  approvalRequestId: string | null
}

interface Envelope<T> {
  success?: boolean
  message?: string
  code?: number
  data?: T
}

export interface CallOptions {
  idempotencyKey?: string
  retries?: number
  /**
   * Query string without the leading `?`. Verified against the live API: the
   * URL carries the query, but the signature covers the bare path only.
   * Including it produces `401 Invalid access sign`.
   */
  query?: string | Record<string, string | number | boolean | readonly string[]>
}

export function createFystackClient(options: FystackClientOptions) {
  const baseUrl = options.baseUrl.replace(/\/+$/, '')
  const basePath = new URL(baseUrl).pathname.replace(/\/+$/, '')
  const timeoutMs = options.timeoutMs ?? 20_000

  // Signatures are single-use and timestamped in seconds, so two calls inside
  // the same second would otherwise collide on replay detection.
  let lastTimestamp = 0
  const nextTimestamp = (): number => {
    const now = Math.floor(Date.now() / 1000)
    lastTimestamp = now > lastTimestamp ? now : lastTimestamp + 1
    return lastTimestamp
  }

  /**
   * Verified recipe: base64(hex(HMAC-SHA256(secret, canonical))), where
   * canonical excludes the query string and uses the literal JSON body.
   */
  const sign = (method: string, path: string, body: string, timestamp: number): string => {
    const canonical = `method=${method}&path=${basePath}${path}&timestamp=${timestamp}&body=${body}`
    const hex = createHmac('sha256', options.apiSecret).update(canonical).digest('hex')
    return Buffer.from(hex, 'utf8').toString('base64')
  }

  async function call<T>(method: string, path: string, payload?: unknown, opts: CallOptions = {}): Promise<T> {
    const body = payload === undefined ? '' : JSON.stringify(payload)
    const retries = opts.retries ?? (method === 'GET' ? 2 : 0)
    const query = normalizeQuery(opts.query)

    const result = await send(
      `${baseUrl}${path}${query === '' ? '' : `?${query}`}`,
      () => {
        const timestamp = nextTimestamp()
        const headers: Record<string, string> = {
          'ACCESS-API-KEY': options.apiKey,
          'ACCESS-TIMESTAMP': String(timestamp),
          'ACCESS-SIGN': sign(method, path, body, timestamp),
          'Content-Type': 'application/json',
          'User-Agent': BROWSER_USER_AGENT,
        }
        if (opts.idempotencyKey !== undefined) headers['X-Idempotency-Key'] = opts.idempotencyKey
        return {
          method,
          headers,
          ...(body === '' ? {} : { body }),
        }
      },
      { timeoutMs, retries, ...(options.fetch === undefined ? {} : { fetch: options.fetch }) },
    )

    const envelope = (result.body ?? {}) as Envelope<T>

    if (result.status >= 400 || envelope.success === false) {
      throw new IntegrationError({
        integration: 'fystack',
        code: String(envelope.code ?? result.status),
        httpStatus: result.status,
        message: envelope.message ?? `Fystack request failed with ${result.status}`,
        details: result.body,
      })
    }

    return envelope.data as T
  }

  const workspacePath = `/workspaces/${options.workspaceId}`

  return {
    /** Escape hatch for endpoints this layer does not model yet. */
    raw<T>(method: string, path: string, payload?: unknown, opts?: CallOptions): Promise<T> {
      return call<T>(method, path, payload, opts)
    },

    /**
     * `GET /wallets/{id}` is bearer-token only (`401` code `2415`), so this list
     * is the only API-key view of wallet metadata — and it currently returns an
     * empty array even when `/workspaces/{id}/balances` proves the wallet
     * exists. Treat Postgres, not Fystack, as the wallet registry.
     */
    async listWallets(
      opts: { includeDisabled?: boolean; limit?: number; offset?: number; search?: string } = {},
    ): Promise<FystackWalletSummary[]> {
      const query: Record<string, string | number | boolean> = {}
      if (opts.includeDisabled !== undefined) query.include_disabled = opts.includeDisabled
      if (opts.limit !== undefined) query.limit = opts.limit
      if (opts.offset !== undefined) query.offset = opts.offset
      if (opts.search !== undefined) query.search = opts.search
      return call('GET', `${workspacePath}/wallets`, undefined, { query })
    },

    /**
     * Creation is asynchronous: this returns a wallet id immediately and every
     * other wallet endpoint answers `404 code 2417` until
     * `GET /wallets/creation-status/{id}` reports `success`.
     */
    async createWallet(input: {
      name: string
      walletType?: 'mpc' | 'hd_mpc' | 'standard'
      walletPurpose?: string
      networkIds?: string[]
    }): Promise<{ walletId: string; status?: string }> {
      const data = await call<{ wallet_id?: string; id?: string; status?: string }>(
        'POST',
        '/wallets',
        {
          name: input.name,
          wallet_type: input.walletType ?? 'mpc',
          wallet_purpose: input.walletPurpose ?? 'payment',
          ...(input.networkIds === undefined ? {} : { network_ids: input.networkIds }),
        },
        { retries: 0 },
      )

      const walletId = data.wallet_id ?? data.id
      if (walletId === undefined) {
        throw new IntegrationError({
          integration: 'fystack',
          code: 'MALFORMED_RESPONSE',
          httpStatus: 200,
          message: 'POST /wallets returned no wallet id',
          details: data,
        })
      }
      return { walletId, status: data.status }
    },

    /**
     * Not an existence check: the live sandbox answers `2417 Key not found` for
     * wallets that are fully working, so `success` may never arrive. Use
     * `getDepositAddress` to find out whether a wallet exists.
     */
    async getWalletCreationStatus(walletId: string): Promise<{ status: string }> {
      const data = await call<{ status?: string }>('GET', `/wallets/creation-status/${walletId}`)
      return { status: data.status ?? 'unknown' }
    },

    /** Per-symbol totals across the workspace; `symbols` is required by the API. */
    async getWorkspaceBalances(symbols: string[]): Promise<FystackWorkspaceBalance[]> {
      return call('GET', `${workspacePath}/balances`, undefined, { query: { symbol: symbols } })
    },

    /** One of `assetId` or `addressType` is required, otherwise the API answers `400` code `2408`. */
    async getDepositAddress(
      walletId: string,
      opts: { assetId?: string; addressType?: string },
    ): Promise<FystackDepositAddress> {
      const query: Record<string, string> = {}
      if (opts.assetId !== undefined) query.asset_id = opts.assetId
      if (opts.addressType !== undefined) query.address_type = opts.addressType
      return call('GET', `/wallets/${walletId}/deposit-address`, undefined, { query })
    },

    async listBalances(walletId: string): Promise<FystackBalance[]> {
      return call('GET', `/wallets/${walletId}/balances`)
    },

    async requestWithdrawal(
      walletId: string,
      input: WithdrawalInput,
      opts: { idempotencyKey: string },
    ): Promise<WithdrawalSubmission> {
      const data = await call<{
        withdrawal: FystackWithdrawal
        auto_approved?: boolean
        approval_bypassed_by_policy?: boolean
      }>(
        'POST',
        `/wallets/${walletId}/request-withdrawal`,
        {
          asset_id: input.assetId,
          amount: input.amount,
          recipient_address: input.recipientAddress,
        },
        { idempotencyKey: opts.idempotencyKey, retries: 0 },
      )

      return {
        withdrawal: data.withdrawal,
        policyBypassed: data.approval_bypassed_by_policy === true,
        autoApproved: data.auto_approved === true,
      }
    },

    async getWithdrawal(walletId: string, withdrawalId: string): Promise<FystackWithdrawal> {
      const data = await call<FystackWithdrawal | { withdrawal: FystackWithdrawal }>(
        'GET',
        `/wallets/${walletId}/withdrawals/${withdrawalId}`,
      )
      return 'withdrawal' in data ? data.withdrawal : data
    },

    async listPolicies(): Promise<FystackPolicy[]> {
      return call('GET', `${workspacePath}/policies`)
    },

    async getPolicy(policyId: string): Promise<FystackPolicy> {
      return call('GET', `${workspacePath}/policies/${policyId}`)
    },

    /**
     * Creation is approval-gated like every other policy write, so a successful
     * call returns `pending_approval` and an approval request — not a live
     * policy. The approval group is required and dashboard-created; discover an
     * existing id with `listPolicies()[].approval_group_id`.
     */
    async createPolicy(input: {
      name: string
      description?: string
      approvalGroupId: string
      rules: ReadonlyArray<{
        triggerAction: string
        condition: string
        effect: 'ALLOW' | 'DENY'
        description?: string
      }>
    }): Promise<PolicyCreation> {
      const data = await call<{
        id?: string
        policy_id?: string
        status?: string
        approval_request_id?: string
        policy?: { id?: string; name?: string; status?: string }
      }>(
        'POST',
        `${workspacePath}/policies`,
        {
          name: input.name,
          ...(input.description === undefined ? {} : { description: input.description }),
          approval_group_id: input.approvalGroupId,
          rules: input.rules.map((rule) => ({
            trigger_action: rule.triggerAction,
            condition: rule.condition,
            effect: rule.effect,
            ...(rule.description === undefined ? {} : { description: rule.description }),
          })),
        },
        { retries: 0 },
      )

      // The live response nests the created policy: { status, policy: { id, ... } }.
      const policyId = data.policy?.id ?? data.policy_id ?? data.id
      if (policyId === undefined) {
        throw new IntegrationError({
          integration: 'fystack',
          code: 'MALFORMED_RESPONSE',
          httpStatus: 200,
          message: 'POST /policies returned no policy id',
          details: data,
        })
      }

      return {
        policyId,
        status: data.status ?? 'unknown',
        approvalRequestId: data.approval_request_id ?? null,
        pendingApproval: (data.status ?? '') === 'pending_approval',
      }
    },

    async attachPolicyToWallets(policyId: string, walletIds: string[]): Promise<PolicyMutation> {
      const data = await call<{ status?: string }>(
        'PUT',
        `${workspacePath}/policies/${policyId}/wallets`,
        { wallet_ids: walletIds },
        { retries: 0 },
      )
      const status = data.status ?? 'unknown'
      return { pendingApproval: status === 'pending_approval', status }
    },

    async validateRule(input: {
      triggerAction: string
      condition: string
      effect: 'ALLOW' | 'DENY'
    }): Promise<boolean> {
      const data = await call<{ valid?: boolean }>('POST', `${workspacePath}/policies/rules/validate`, {
        trigger_action: input.triggerAction,
        condition: input.condition,
        effect: input.effect,
      })
      return data.valid === true
    },
  }
}

function normalizeQuery(
  query: string | Record<string, string | number | boolean | readonly string[]> | undefined,
): string {
  if (query === undefined) return ''
  if (typeof query === 'string') return query.replace(/^\?/, '')

  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (Array.isArray(value)) {
      for (const item of value) params.append(key, String(item))
    } else {
      params.append(key, String(value))
    }
  }
  return params.toString()
}

export type FystackClient = ReturnType<typeof createFystackClient>
