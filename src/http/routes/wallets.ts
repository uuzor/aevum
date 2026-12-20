import type { FastifyInstance } from 'fastify'
import { WALLET_TYPES } from '../../wallets/values.ts'
import type { WalletType } from '../../wallets/values.ts'
import { WalletError } from '../../wallets/errors.ts'
import { requireBearer } from '../bearer.ts'
import type { AppDependencies } from '../deps.ts'
import { ValidationError } from '../errors.ts'
import { requireIdempotencyKey } from '../idempotency.ts'
import { createRateLimiter, enforceRateLimit } from '../rate-limit.ts'
import { asObject, requiredString } from '../validate.ts'

const WINDOW_MS = 5 * 60 * 1000
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function registerWalletRoutes(app: FastifyInstance, deps: AppDependencies): void {
  const provisionPerOwner = createRateLimiter({ limit: 5, windowMs: WINDOW_MS })
  const withdrawPerOwner = createRateLimiter({ limit: 30, windowMs: WINDOW_MS })

  app.post('/wallets/provision', async (request, reply) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    const idempotencyKey = requireIdempotencyKey(request.headers['idempotency-key'])
    enforceRateLimit(provisionPerOwner, `owner:${session.address}`)

    const body =
      request.body === undefined || request.body === null ? {} : asObject(request.body)

    const result = await deps.wallets.provision(
      session.address,
      { walletType: readWalletType(body.walletType), label: readLabel(body.label) },
      idempotencyKey,
      session.network,
    )

    return reply
      .status(result.replayed ? 200 : 201)
      .send({ wallet: result.wallet, replayed: result.replayed })
  })

  app.get('/wallets/:id', async (request) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    const params = request.params as { id: string }
    return { wallet: await deps.wallets.get(session.address, requireUuid(params.id), session.network) }
  })

  /**
   * Re-requesting a ceiling is how an account changes its limits, and how an
   * operator retries after a vendor refusal. The response says what is actually
   * in force, which is usually "pending_approval" until a human signs.
   */
  app.post('/wallets/:id/ceiling', async (request, reply) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    const idempotencyKey = requireIdempotencyKey(request.headers['idempotency-key'])
    void idempotencyKey
    enforceRateLimit(provisionPerOwner, `owner:${session.address}`)

    if (deps.ceilings === undefined) throw new WalletError('CEILING_UNAVAILABLE', 'ceilings are not configured')

    const params = request.params as { id: string }
    const wallet = await deps.wallets.get(session.address, requireUuid(params.id), session.network)
    const body = request.body === undefined || request.body === null ? {} : asObject(request.body)

    const spec = readCeilingSpec(body)
    const ceiling = await deps.ceilings.request(wallet.id, spec)
    return reply.status(202).send({ ceiling })
  })

  app.post('/wallets/:id/ceiling/reconcile', async (request) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    if (deps.ceilings === undefined) throw new WalletError('CEILING_UNAVAILABLE', 'ceilings are not configured')

    const params = request.params as { id: string }
    const wallet = await deps.wallets.get(session.address, requireUuid(params.id), session.network)
    return { ceiling: await deps.ceilings.reconcile(wallet.id) }
  })

  app.get('/wallets', async (request) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    return { wallets: await deps.wallets.list(session.address, session.network) }
  })

  app.post('/wallets/:id/withdraw', async (request, reply) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    const idempotencyKey = requireIdempotencyKey(request.headers['idempotency-key'])
    enforceRateLimit(withdrawPerOwner, `owner:${session.address}`)

    const params = request.params as { id: string }
    const body = asObject(request.body)

    const result = await deps.wallets.withdraw(
      session.address,
      requireUuid(params.id),
      {
        assetId: requiredString(body, 'assetId', 128),
        amount: requiredString(body, 'amount', 64),
        recipientAddress: requiredString(body, 'recipientAddress', 128),
      },
      idempotencyKey,
      session.network,
    )

    // 202: accepted and in flight, which is what a withdrawal is until Fystack settles it.
    return reply
      .status(result.replayed ? 200 : 202)
      .send({ withdrawal: result.withdrawal, replayed: result.replayed })
  })

  app.get('/wallets/:id/withdrawals/:withdrawalId', async (request) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    const params = request.params as { id: string; withdrawalId: string }

    return {
      withdrawal: await deps.wallets.getWithdrawal(
        session.address,
        requireUuid(params.id),
        requireUuid(params.withdrawalId),
        session.network,
      ),
    }
  })
}

/** An id that is not a UUID cannot name a row, and must never reach Postgres as one. */
function requireUuid(value: string): string {
  if (!UUID_PATTERN.test(value)) throw new WalletError('WALLET_NOT_FOUND', 'wallet not found')
  return value
}

function readCeilingSpec(body: Record<string, unknown>) {
  const perTransactionUsd = readUsd(body.perTransactionUsd, 'perTransactionUsd', 200)
  const dailyUsd = readUsd(body.dailyUsd, 'dailyUsd', 500)
  if (perTransactionUsd > dailyUsd) {
    throw new ValidationError('dailyUsd', 'dailyUsd must be at least perTransactionUsd')
  }

  const hourlyCount = body.hourlyCount === undefined ? 10 : Number(body.hourlyCount)
  if (!Number.isInteger(hourlyCount) || hourlyCount <= 0 || hourlyCount > 1000) {
    throw new ValidationError('hourlyCount', 'hourlyCount must be a whole number from 1 to 1000')
  }

  const assets = readAssets(body.assets)
  const autoApproveKeyId =
    body.autoApproveKeyId === undefined || body.autoApproveKeyId === null
      ? (process.env.FYSTACK_API_KEY_ID?.trim() || null)
      : readKeyId(body.autoApproveKeyId)

  return { perTransactionUsd, dailyUsd, hourlyCount, assets, autoApproveKeyId }
}

function readUsd(raw: unknown, field: string, fallback: number): number {
  if (raw === undefined || raw === null) return fallback
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0 || value > 1_000_000) {
    throw new ValidationError(field, `${field} must be a positive number`)
  }
  return value
}

/** An empty list would mean "no asset may leave", which is never what a caller means. */
function readAssets(raw: unknown): string[] {
  if (raw === undefined || raw === null) return ['USDC', 'XLM']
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

function readKeyId(raw: unknown): string | null {
  if (raw === null) return null
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new ValidationError('autoApproveKeyId', 'autoApproveKeyId must be a vendor key id or null')
  }
  return raw.trim()
}

function readWalletType(raw: unknown): WalletType | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'string' || !(WALLET_TYPES as readonly string[]).includes(raw)) {
    throw new WalletError('INVALID_WALLET_TYPE', `walletType must be one of ${WALLET_TYPES.join(', ')}`)
  }
  return raw as WalletType
}

function readLabel(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new ValidationError('label', 'label must be a non-empty string')
  }
  if (raw.length > 64) throw new ValidationError('label', 'label must be at most 64 characters')
  return raw.trim()
}
