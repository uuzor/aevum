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
