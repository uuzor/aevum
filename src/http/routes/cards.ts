import type { FastifyInstance } from 'fastify'

import { requireBearer } from '../bearer.ts'
import type { AppDependencies } from '../deps.ts'
import { ValidationError } from '../errors.ts'
import { createRateLimiter, enforceRateLimit } from '../rate-limit.ts'
import { asObject, optionalString, requiredString } from '../validate.ts'

const WINDOW_MS = 5 * 60 * 1000
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function registerCardRoutes(app: FastifyInstance, deps: AppDependencies): void {
  if (deps.cards === undefined) return
  const cards = deps.cards
  const cardWrites = createRateLimiter({ limit: 30, windowMs: WINDOW_MS })
  // An agent loop can spend quickly; the limit that matters is on chain, so this
  // only stops a runaway client from hammering RPC.
  const charges = createRateLimiter({ limit: 120, windowMs: WINDOW_MS })

  app.get('/cards/network', async () => ({ network: cards.deployParams() }))

  /**
   * The relayer the smart-account kit posts to. No bearer token: the credential
   * is the signed auth entry inside the payload, and it is the contract that
   * checks it. Rate-limited because it spends our fee balance.
   */
  app.post('/cards/relay', async (request) => {
    enforceRateLimit(cardWrites, `relay:${request.ip}`)
    const body = asObject(request.body)
    return cards.relay({ func: requiredString(body, 'func', 200_000), auth: readAuthEntries(body.auth) })
  })

  app.post('/accounts/:id/cards', async (request, reply) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    enforceRateLimit(cardWrites, `owner:${session.address}`)
    const body = asObject(request.body)
    const card = await cards.createCard({
      accountId: requireUuid((request.params as { id: string }).id),
      ownerAddress: session.address,
      label: requiredString(body, 'label', 60),
      asset: readAsset(body),
    })
    return reply.status(201).send({ card, network: cards.deployParams() })
  })

  app.get('/accounts/:id/cards', async (request) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    return { cards: await cards.list(requireUuid((request.params as { id: string }).id)) }
  })

  app.get('/accounts/:id/cards/:cardId', async (request) => {
    await deps.auth.authenticate(requireBearer(request.headers.authorization))
    const params = request.params as { id: string; cardId: string }
    return { card: await cards.get(requireUuid(params.id), requireUuid(params.cardId)) }
  })

  /** The browser has deployed the contract and hands the address back. */
  app.post('/accounts/:id/cards/:cardId/activate', async (request) => {
    await deps.auth.authenticate(requireBearer(request.headers.authorization))
    const body = asObject(request.body)
    const params = request.params as { id: string; cardId: string }
    return {
      card: await cards.activate(requireUuid(params.id), requireUuid(params.cardId), {
        smartAccount: requiredString(body, 'smartAccount', 64),
        credentialId: requiredString(body, 'credentialId', 256),
        wasmHash: requiredString(body, 'wasmHash', 64),
      }),
    }
  })

  app.post('/accounts/:id/cards/:cardId/fund', async (request) => {
    await deps.auth.authenticate(requireBearer(request.headers.authorization))
    const body = asObject(request.body)
    const params = request.params as { id: string; cardId: string }
    return {
      card: await cards.fund(
        requireUuid(params.id),
        requireUuid(params.cardId),
        requiredString(body, 'amount', 32),
      ),
    }
  })

  app.post('/accounts/:id/cards/:cardId/freeze', async (request) => {
    await deps.auth.authenticate(requireBearer(request.headers.authorization))
    const params = request.params as { id: string; cardId: string }
    return { card: await cards.freeze(requireUuid(params.id), requireUuid(params.cardId)) }
  })

  app.post('/accounts/:id/cards/:cardId/unfreeze', async (request) => {
    await deps.auth.authenticate(requireBearer(request.headers.authorization))
    const params = request.params as { id: string; cardId: string }
    return { card: await cards.unfreeze(requireUuid(params.id), requireUuid(params.cardId)) }
  })

  /**
   * Issues an agent: a key, and the grant the browser needs to put that key on
   * the account's rule. The secret is returned once, here, and never again.
   */
  app.post('/accounts/:id/cards/:cardId/agents', async (request, reply) => {
    await deps.auth.authenticate(requireBearer(request.headers.authorization))
    const body = asObject(request.body)
    const params = request.params as { id: string; cardId: string }
    const issued = await cards.issueAgent(requireUuid(params.id), requireUuid(params.cardId), {
      label: requiredString(body, 'label', 60),
      limit: requiredString(body, 'limit', 32),
      ...(body.periodLedgers === undefined ? {} : { periodLedgers: readLedgerCount(body.periodLedgers) }),
    })
    return reply.status(201).send(issued)
  })

  app.post('/accounts/:id/cards/:cardId/agents/:agentId/confirm', async (request) => {
    await deps.auth.authenticate(requireBearer(request.headers.authorization))
    const body = asObject(request.body)
    const params = request.params as { id: string; cardId: string; agentId: string }
    return {
      agent: await cards.confirmAgent(
        requireUuid(params.id),
        requireUuid(params.cardId),
        requireUuid(params.agentId),
        { ruleId: readRuleId(body.ruleId) },
      ),
    }
  })

  app.post('/accounts/:id/cards/:cardId/agents/:agentId/revoke', async (request) => {
    await deps.auth.authenticate(requireBearer(request.headers.authorization))
    const params = request.params as { id: string; cardId: string; agentId: string }
    return {
      agent: await cards.revokeAgent(
        requireUuid(params.id),
        requireUuid(params.cardId),
        requireUuid(params.agentId),
      ),
    }
  })

  /**
   * The agent door. No session, no cookie: the agent's own key is the
   * credential, and the card's rule decides what it may do. A refusal is a 422
   * that names the reason, because an agent needs to know whether to retry
   * later, top up, or stop.
   */
  app.post('/cards/charge', async (request, reply) => {
    const body = asObject(request.body)
    const secret = readAgentKey(request.headers['x-agent-key'])
    enforceRateLimit(charges, `agent:${secret.slice(-8)}`)

    const charge = await cards.charge(secret, {
      destination: requiredString(body, 'destination', 64),
      amount: requiredString(body, 'amount', 32),
      memo: optionalString(body, 'memo', 28),
      idempotencyKey: readIdempotency(body.idempotencyKey),
    })

    const status = charge.state === 'settled' ? 200 : charge.state === 'refused' ? 422 : 502
    return reply.status(status).send({ charge })
  })
}

function readAsset(body: Record<string, unknown>): { code: string; issuer: string | null } {
  const code = requiredString(body, 'asset', 12).toUpperCase()
  if (code === 'XLM') return { code, issuer: null }
  const issuer = optionalString(body, 'issuer', 64)
  if (issuer === undefined) throw new ValidationError('issuer', 'a non-native asset needs its issuer')
  return { code, issuer }
}

function readLedgerCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 10_000_000) {
    throw new ValidationError('periodLedgers', 'periodLedgers must be a positive whole number of ledgers')
  }
  return value
}

function readRuleId(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new ValidationError('ruleId', 'ruleId must be a non-negative whole number')
  }
  return value
}

function readAuthEntries(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 8) {
    throw new ValidationError('auth', 'auth must be a non-empty list of base64 auth entries')
  }
  return value.map((entry) => {
    if (typeof entry !== 'string' || entry === '' || entry.length > 200_000) {
      throw new ValidationError('auth', 'each auth entry must be a base64 string')
    }
    return entry
  })
}

function readIdempotency(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > 128) {
    throw new ValidationError('idempotencyKey', 'idempotencyKey is required and at most 128 characters')
  }
  return value.trim()
}

function readAgentKey(header: unknown): string {
  const value = Array.isArray(header) ? header[0] : header
  if (typeof value !== 'string' || !value.startsWith('S')) {
    throw new ValidationError('x-agent-key', 'x-agent-key must carry the agent’s Stellar secret key')
  }
  return value.trim()
}

function requireUuid(value: string): string {
  if (!UUID_PATTERN.test(value)) throw new ValidationError('id', 'expected a UUID')
  return value
}
