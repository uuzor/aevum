import type { FastifyInstance } from 'fastify'
import { requireBearer } from '../bearer.ts'
import { requestNetwork } from '../network.ts'
import type { NoncePurpose } from '../../auth/message.ts'
import type { AppDependencies } from '../deps.ts'
import { ValidationError } from '../errors.ts'
import { asObject, optionalString, requiredString } from '../validate.ts'
import { createRateLimiter, enforceRateLimit } from '../rate-limit.ts'

const WINDOW_MS = 5 * 60 * 1000

export function registerAuthRoutes(app: FastifyInstance, deps: AppDependencies): void {
  const noncePerAddress = createRateLimiter({ limit: 10, windowMs: WINDOW_MS })
  const noncePerIp = createRateLimiter({ limit: 30, windowMs: WINDOW_MS })
  const verifyPerAddress = createRateLimiter({ limit: 10, windowMs: WINDOW_MS })
  const sessionPerIp = createRateLimiter({ limit: 30, windowMs: WINDOW_MS })

  app.post('/auth/nonce', async (request) => {
    const body = asObject(request.body)
    const address = requiredString(body, 'address', 128)

    enforceRateLimit(noncePerIp, `ip:${request.ip}`)
    enforceRateLimit(noncePerAddress, `addr:${address}`)

    const challenge = await deps.auth.issueNonce(
      address,
      readPurpose(body.purpose),
      requestNetwork(request),
    )
    return {
      address: challenge.address,
      domain: challenge.domain,
      network: challenge.network,
      nonce: challenge.nonce,
      issuedAt: challenge.issuedAt.toISOString(),
      expiresAt: challenge.expiresAt.toISOString(),
      message: challenge.message,
      purpose: readPurpose(body.purpose),
    }
  })

  app.post('/auth/verify', async (request) => {
    const body = asObject(request.body)
    const address = requiredString(body, 'address', 128)
    const nonce = requiredString(body, 'nonce', 256)
    const signature = requiredString(body, 'signature', 512)
    const signer = optionalString(body, 'signer', 128)
    const scheme = optionalString(body, 'scheme', 16) === 'cavos' ? 'cavos' : undefined

    enforceRateLimit(verifyPerAddress, `addr:${address}`)

    const grant = await deps.auth.verifySignIn(
      { address, nonce, signature, signer, scheme },
      requestNetwork(request),
    )
    return {
      token: grant.token,
      tokenType: 'Bearer',
      address: grant.address,
      sessionId: grant.sessionId,
      network: grant.network,
      expiresAt: grant.expiresAt.toISOString(),
    }
  })

  app.post('/auth/refresh', async (request) => {
    enforceRateLimit(sessionPerIp, `ip:${request.ip}`)
    const grant = await deps.auth.refresh(requireBearer(request.headers.authorization))
    return {
      token: grant.token,
      tokenType: 'Bearer',
      address: grant.address,
      sessionId: grant.sessionId,
      network: grant.network,
      expiresAt: grant.expiresAt.toISOString(),
    }
  })

  app.post('/auth/logout', async (request, reply) => {
    enforceRateLimit(sessionPerIp, `ip:${request.ip}`)
    await deps.auth.logout(requireBearer(request.headers.authorization))
    return reply.status(204).send()
  })

  app.get('/me', async (request) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))

    return {
      address: session.address,
      profile: await deps.profiles.me(session.address),
      session: {
        id: session.sessionId,
        network: session.network,
        expiresAt: session.expiresAt.toISOString(),
      },
    }
  })
}

/** Only the purposes this service actually consumes are issuable. */
function readPurpose(value: unknown): NoncePurpose {
  if (value === undefined || value === null) return 'sign-in'
  if (value !== 'sign-in' && value !== 'link-wallet') {
    throw new ValidationError('purpose', "purpose must be 'sign-in' or 'link-wallet'")
  }
  return value
}
