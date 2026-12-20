import type { FastifyInstance } from 'fastify'
import { AccountError, type AccountRole } from '../../accounts/index.ts'
import { requireBearer } from '../bearer.ts'
import type { AppDependencies } from '../deps.ts'
import { ValidationError } from '../errors.ts'
import { requireIdempotencyKey } from '../idempotency.ts'
import { createRateLimiter, enforceRateLimit } from '../rate-limit.ts'
import { asObject, requiredString } from '../validate.ts'

const WINDOW_MS = 5 * 60 * 1000
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ROLES: readonly AccountRole[] = ['approver', 'spender', 'viewer']
const REQUEST_STATES = ['pending', 'approved', 'denied', 'expired', 'executed', 'failed'] as const

export function registerAccountRoutes(app: FastifyInstance, deps: AppDependencies): void {
  if (deps.accounts === undefined) return
  const accounts = deps.accounts
  const requests = deps.payoutRequests
  const writePerOwner = createRateLimiter({ limit: 30, windowMs: WINDOW_MS })

  app.post('/accounts', async (request, reply) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    enforceRateLimit(writePerOwner, `owner:${session.address}`)

    const body = asObject(request.body)
    const account = await accounts.create(session.address, {
      name: requiredString(body, 'name', 64),
      ...(body.kind === undefined ? {} : { kind: readKind(body.kind) }),
      ...(body.limits === undefined ? {} : { limits: readLimits(body.limits) }),
    })

    return reply.status(201).send({ account })
  })

  app.get('/accounts', async (request) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    return { accounts: await accounts.list(session.address) }
  })

  app.get('/accounts/:id', async (request) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    return { account: await accounts.get(session.address, requireUuid((request.params as { id: string }).id)) }
  })

  app.post('/accounts/:id/members', async (request, reply) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    const body = asObject(request.body)
    const member = await accounts.addMember(
      session.address,
      requireUuid((request.params as { id: string }).id),
      { address: requiredString(body, 'address', 128), role: readRole(body.role) },
    )
    return reply.status(201).send({ member })
  })

  app.delete('/accounts/:id/members/:memberId', async (request, reply) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    const params = request.params as { id: string; memberId: string }
    await accounts.removeMember(session.address, requireUuid(params.id), requireUuid(params.memberId))
    return reply.status(204).send()
  })

  app.put('/accounts/:id/limits', async (request) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    const body = asObject(request.body)
    return {
      account: await accounts.updateLimits(
        session.address,
        requireUuid((request.params as { id: string }).id),
        readLimits(body),
      ),
    }
  })

  /**
   * A child account is a vendor wallet plus a paid Stellar reserve plus a custody
   * ceiling. It is the only route that spends money before anything is paid in.
   */
  app.post('/accounts/:id/wallets', async (request, reply) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    const idempotencyKey = requireIdempotencyKey(request.headers['idempotency-key'])
    enforceRateLimit(writePerOwner, `owner:${session.address}`)

    const body = request.body === undefined || request.body === null ? {} : asObject(request.body)
    const result = await accounts.createChildWallet(
      session.address,
      requireUuid((request.params as { id: string }).id),
      { ...(body.label === undefined ? {} : { label: readLabel(body.label) }) },
      idempotencyKey,
      session.network,
    )

    return reply.status(result.replayed ? 200 : 201).send(result)
  })

  /** Paying out of a child account: our limits first, the vendor's ceiling second. */
  app.post('/accounts/:id/wallets/:walletId/payouts', async (request, reply) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    const idempotencyKey = requireIdempotencyKey(request.headers['idempotency-key'])
    enforceRateLimit(writePerOwner, `owner:${session.address}`)

    const params = request.params as { id: string; walletId: string }
    const body = asObject(request.body)

    const result = await accounts.payout(
      session.address,
      requireUuid(params.id),
      requireUuid(params.walletId),
      {
        assetId: requiredString(body, 'assetId', 128),
        amount: requiredString(body, 'amount', 64),
        recipientAddress: requiredString(body, 'recipientAddress', 128),
        ...(body.memo === undefined ? {} : { memo: readLabel(body.memo) }),
      },
      idempotencyKey,
      session.network,
    )

    return reply.status(result.replayed ? 200 : 202).send(result)
  })

  /**
   * What a payout would do, without doing it. The send screen asks this before
   * it submits, so the child is told "this needs approval" up front instead of
   * after the money has already been judged.
   */
  app.post('/accounts/:id/preview', async (request) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    const body = asObject(request.body)
    return await accounts.preview(
      session.address,
      requireUuid((request.params as { id: string }).id),
      { assetId: requiredString(body, 'assetId', 128), amount: requiredString(body, 'amount', 64) },
    )
  })

  /**
   * The family path. Below the limit this pays at once and returns `executed`;
   * above it, it opens a request the owner has to approve. One route, because
   * the child should not have to know which case they are in.
   */
  app.post('/accounts/:id/payout-requests', async (request, reply) => {
    if (requests === undefined) throw new ValidationError('payoutRequests', 'approvals are not configured')
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    const idempotencyKey = requireIdempotencyKey(request.headers['idempotency-key'])
    enforceRateLimit(writePerOwner, `owner:${session.address}`)

    const params = request.params as { id: string }
    const body = asObject(request.body)

    const result = await requests.request(
      session.address,
      requireUuid(params.id),
      requireUuid(requiredString(body, 'walletId', 64)),
      {
        assetId: requiredString(body, 'assetId', 128),
        amount: requiredString(body, 'amount', 64),
        recipientAddress: requiredString(body, 'recipientAddress', 128),
        ...(body.memo === undefined ? {} : { memo: readLabel(body.memo) }),
      },
      idempotencyKey,
      session.network,
    )

    return reply.status(result.outcome === 'executed' ? 202 : 201).send(result)
  })

  app.get('/accounts/:id/payout-requests', async (request) => {
    if (requests === undefined) throw new ValidationError('payoutRequests', 'approvals are not configured')
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    const query = request.query as { state?: string }
    return {
      requests: await requests.list(
        session.address,
        requireUuid((request.params as { id: string }).id),
        query.state === undefined ? undefined : readRequestState(query.state),
      ),
    }
  })

  app.get('/accounts/:id/payout-requests/:requestId', async (request) => {
    if (requests === undefined) throw new ValidationError('payoutRequests', 'approvals are not configured')
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    const params = request.params as { id: string; requestId: string }
    return {
      request: await requests.get(
        session.address,
        requireUuid(params.id),
        requireUuid(params.requestId),
      ),
    }
  })

  app.post('/accounts/:id/payout-requests/:requestId/approve', async (request) => {
    if (requests === undefined) throw new ValidationError('payoutRequests', 'approvals are not configured')
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    const params = request.params as { id: string; requestId: string }
    return await requests.approve(
      session.address,
      requireUuid(params.id),
      requireUuid(params.requestId),
      session.network,
    )
  })

  app.post('/accounts/:id/payout-requests/:requestId/deny', async (request) => {
    if (requests === undefined) throw new ValidationError('payoutRequests', 'approvals are not configured')
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    const params = request.params as { id: string; requestId: string }
    const body = request.body === undefined || request.body === null ? {} : asObject(request.body)
    return {
      request: await requests.deny(
        session.address,
        requireUuid(params.id),
        requireUuid(params.requestId),
        body.reason === undefined ? undefined : readLabel(body.reason),
      ),
    }
  })

  /**
   * An agent budget is a policy pinned to a vendor key id. The key itself is
   * minted in the Fystack dashboard (wallet-scoped keys have no API), so this
   * records an existing key and wraps it in a budget.
   */
  app.post('/accounts/:id/agents', async (request, reply) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    if (deps.agents === undefined) throw new ValidationError('agents', 'agent budgets are not configured')

    const accountId = requireUuid((request.params as { id: string }).id)
    const body = asObject(request.body)
    // Membership is checked by the account service, which owns the roles.
    await accounts.get(session.address, accountId)

    const budget = await deps.agents.create(session.address, accountId, {
      label: requiredString(body, 'label', 64),
      keyId: requiredString(body, 'keyId', 64),
      ...(body.walletId === undefined ? {} : { walletId: requireUuid(String(body.walletId)) }),
      perTransactionUsd: readPositive(body.perTransactionUsd, 'perTransactionUsd'),
      dailyUsd: readPositive(body.dailyUsd, 'dailyUsd'),
      assets: readAssets(body.assets),
    })

    return reply.status(202).send({ agent: budget })
  })

  app.get('/accounts/:id/agents', async (request) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    if (deps.agents === undefined) throw new ValidationError('agents', 'agent budgets are not configured')

    const accountId = requireUuid((request.params as { id: string }).id)
    await accounts.get(session.address, accountId)
    return { agents: await deps.agents.list(session.address, accountId) }
  })

  app.post('/accounts/:id/agents/:agentId/reconcile', async (request) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    if (deps.agents === undefined) throw new ValidationError('agents', 'agent budgets are not configured')

    const params = request.params as { id: string; agentId: string }
    const accountId = requireUuid(params.id)
    await accounts.get(session.address, accountId)
    return { agent: await deps.agents.reconcile(session.address, accountId, requireUuid(params.agentId)) }
  })

  app.get('/accounts/:id/ledger', async (request) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    const query = request.query as { limit?: string }
    const limit = query.limit === undefined ? 50 : Number(query.limit)
    if (!Number.isInteger(limit) || limit <= 0 || limit > 200) {
      throw new ValidationError('limit', 'limit must be a whole number from 1 to 200')
    }
    return {
      entries: await accounts.ledger(
        session.address,
        requireUuid((request.params as { id: string }).id),
        limit,
      ),
    }
  })
}

function requireUuid(value: string): string {
  if (!UUID_PATTERN.test(value)) throw new AccountError('ACCOUNT_NOT_FOUND', 'account not found')
  return value
}

function readRequestState(raw: unknown): (typeof REQUEST_STATES)[number] {
  if (typeof raw !== 'string' || !REQUEST_STATES.includes(raw as never)) {
    throw new ValidationError('state', `state must be one of ${REQUEST_STATES.join(', ')}`)
  }
  return raw as (typeof REQUEST_STATES)[number]
}

function readKind(raw: unknown): 'household' | 'team' {
  if (raw !== 'household' && raw !== 'team') {
    throw new ValidationError('kind', 'kind must be household or team')
  }
  return raw
}

function readRole(raw: unknown): AccountRole {
  if (typeof raw !== 'string' || !(ROLES as readonly string[]).includes(raw)) {
    throw new ValidationError('role', `role must be one of ${ROLES.join(', ')}`)
  }
  return raw as AccountRole
}

function readLabel(raw: unknown): string {
  if (typeof raw !== 'string' || raw.trim() === '' || raw.length > 64) {
    throw new ValidationError('label', 'label must be a non-empty string of at most 64 characters')
  }
  return raw.trim()
}

function readLimits(raw: unknown): {
  perTransactionUsd?: number
  dailyUsd?: number
  hourlyCount?: number
  assets?: string[]
} {
  const body = asObject(raw)
  const limits: { perTransactionUsd?: number; dailyUsd?: number; hourlyCount?: number; assets?: string[] } = {}

  if (body.perTransactionUsd !== undefined) {
    limits.perTransactionUsd = readPositive(body.perTransactionUsd, 'perTransactionUsd')
  }
  if (body.dailyUsd !== undefined) limits.dailyUsd = readPositive(body.dailyUsd, 'dailyUsd')
  if (body.hourlyCount !== undefined) {
    const count = Number(body.hourlyCount)
    if (!Number.isInteger(count) || count <= 0 || count > 1000) {
      throw new ValidationError('hourlyCount', 'hourlyCount must be a whole number from 1 to 1000')
    }
    limits.hourlyCount = count
  }
  if (body.assets !== undefined) {
    if (!Array.isArray(body.assets) || body.assets.length === 0 || body.assets.length > 10) {
      throw new ValidationError('assets', 'assets must be a non-empty array of at most 10 symbols')
    }
    limits.assets = body.assets.map((entry) => {
      if (typeof entry !== 'string' || !/^[A-Z0-9]{2,12}$/.test(entry)) {
        throw new ValidationError('assets', 'each asset must be an uppercase symbol')
      }
      return entry
    })
  }

  return limits
}

function readAssets(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 10) {
    throw new ValidationError('assets', 'assets must be a non-empty array of at most 10 symbols')
  }
  return raw.map((entry) => {
    if (typeof entry !== 'string' || !/^[A-Z0-9]{2,12}$/.test(entry)) {
      throw new ValidationError('assets', 'each asset must be an uppercase symbol')
    }
    return entry
  })
}

function readPositive(raw: unknown, field: string): number {
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0 || value > 1_000_000) {
    throw new ValidationError(field, `${field} must be a positive number`)
  }
  return value
}
