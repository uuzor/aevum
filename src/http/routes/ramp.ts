import type { FastifyInstance } from 'fastify'
import { isEd25519Address } from '../../auth/signature.ts'
import { requireBearer } from '../bearer.ts'
import type { AppDependencies } from '../deps.ts'
import { ValidationError } from '../errors.ts'
import { requireIdempotencyKey } from '../idempotency.ts'
import { createRateLimiter, enforceRateLimit } from '../rate-limit.ts'
import { asObject, requiredString } from '../validate.ts'

const WINDOW_MS = 5 * 60 * 1000
const TX_HASH_PATTERN = /^[0-9a-f]{64}$/i

export function registerRampRoutes(app: FastifyInstance, deps: AppDependencies): void {
  // Creating a user is a vendor-side write that can never be undone, so it is
  // the tightest limit here.
  const userPerOwner = createRateLimiter({ limit: 10, windowMs: WINDOW_MS })
  // Every link mints a new Didit session; the client only needs one per attempt.
  const linkPerOwner = createRateLimiter({ limit: 10, windowMs: WINDOW_MS })
  // The client polls status while the user is inside the hosted flow. The
  // service serves readings younger than 5s from cache, so this bounds the
  // caller, not the vendor.
  const readPerOwner = createRateLimiter({ limit: 120, windowMs: WINDOW_MS })
  const marketsPerOwner = createRateLimiter({ limit: 60, windowMs: WINDOW_MS })
  // Each quote is a vendor call and the user edits the amount as they type, so
  // the limit has to be loose enough for a real form but not for a script.
  const quotePerOwner = createRateLimiter({ limit: 60, windowMs: WINDOW_MS })
  // An order is a vendor-side write that the user then has to pay for.
  const orderPerOwner = createRateLimiter({ limit: 20, windowMs: WINDOW_MS })
  const verifyPerOwner = createRateLimiter({ limit: 20, windowMs: WINDOW_MS })
  // Linking is a vendor write plus a signature check, and a user does it once.
  const walletLinkPerOwner = createRateLimiter({ limit: 10, windowMs: WINDOW_MS })

  app.post('/ramp/users', async (request, reply) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    enforceRateLimit(userPerOwner, `owner:${session.address}`)

    const { user, created } = await deps.ramp.ensureUser(session.address)
    return reply.status(created ? 201 : 200).send({ user })
  })

  app.get('/ramp/users/:id', async (request) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    enforceRateLimit(readPerOwner, `owner:${session.address}`)

    const { id } = request.params as { id: string }
    return { user: await deps.ramp.status(session.address, id) }
  })

  app.post('/ramp/users/:id/kyc-link', async (request) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    enforceRateLimit(linkPerOwner, `owner:${session.address}`)

    const { id } = request.params as { id: string }
    return deps.ramp.kycLink(session.address, id)
  })

  app.get('/ramp/users/:id/markets', async (request) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    enforceRateLimit(marketsPerOwner, `owner:${session.address}`)

    const { id } = request.params as { id: string }
    return { markets: await deps.ramp.markets(session.address, id) }
  })

  app.post('/ramp/users/:id/wallet', async (request) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    enforceRateLimit(walletLinkPerOwner, `owner:${session.address}`)

    const body = asObject(request.body)
    const address = requiredString(body, 'address', 128)
    if (!isEd25519Address(address)) {
      throw new ValidationError('address', 'address must be a Stellar account id')
    }

    const { id } = request.params as { id: string }
    return {
      wallet: await deps.ramp.linkWallet(session.address, id, {
        address,
        nonce: requiredString(body, 'nonce', 128),
        signature: requiredString(body, 'signature', 256),
      }),
    }
  })

  app.post('/ramp/quote', async (request) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    enforceRateLimit(quotePerOwner, `owner:${session.address}`)

    const body = asObject(request.body)
    return deps.ramp.quote(session.address, {
      qrString: requiredString(body, 'qrString', 4096),
      amount: readAmount(body.amount),
      chainId: readChainId(body.chainId),
      settlementCurrency: readSettlementCurrency(body.settlementCurrency),
    })
  })

  app.post('/ramp/orders', async (request, reply) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    const idempotencyKey = requireIdempotencyKey(request.headers['idempotency-key'])
    enforceRateLimit(orderPerOwner, `owner:${session.address}`)

    const body = asObject(request.body)
    const { order, replayed } = await deps.ramp.placeOrder(
      session.address,
      { quoteId: requiredString(body, 'quoteId') },
      idempotencyKey,
    )
    return reply.status(replayed ? 200 : 201).send({ order })
  })

  app.post('/ramp/orders/:id/verify', async (request) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    enforceRateLimit(verifyPerOwner, `owner:${session.address}`)

    const body = asObject(request.body)
    const transactionHash = requiredString(body, 'txHash', 64)
    if (!TX_HASH_PATTERN.test(transactionHash)) {
      throw new ValidationError('txHash', 'txHash must be a 64-character hex transaction hash')
    }

    const { id } = request.params as { id: string }
    return deps.ramp.verify(session.address, id, transactionHash)
  })

  app.get('/ramp/orders/:id', async (request) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    enforceRateLimit(readPerOwner, `owner:${session.address}`)

    const { id } = request.params as { id: string }
    return { order: await deps.ramp.order(session.address, id) }
  })
}

/**
 * The amount is denominated in the QR's own currency — `20000` means 20,000 VND
 * for a VND QR — so it must stay a number the vendor can read, never a string we
 * silently coerce.
 */
function readAmount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new ValidationError('amount', 'amount must be a positive number in the QR currency')
  }
  return value
}

function readChainId(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new ValidationError('chainId', 'chainId must be a positive integer')
  }
  return value
}

function readSettlementCurrency(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ValidationError('settlementCurrency', 'settlementCurrency must be a non-empty string')
  }
  return value.trim().toUpperCase()
}
