import cors from '@fastify/cors'
import Fastify from 'fastify'
import type { FastifyError, FastifyInstance } from 'fastify'
import { AccountError } from '../accounts/errors.ts'
import { AuthError } from '../auth/errors.ts'
import { IdempotencyConflictError } from '../db/errors.ts'
import { isIntegrationError } from '../integrations/errors.ts'
import { WalletError } from '../wallets/errors.ts'
import { defaultHttpConfig } from './config.ts'
import type { AppDependencies } from './deps.ts'
import { AppError } from './errors.ts'
import { isCardError } from '../cards/errors.ts'
import { registerAccountRoutes } from './routes/accounts.ts'
import { registerCardRoutes } from './routes/cards.ts'
import { registerAuthRoutes } from './routes/auth.ts'
import { registerHealthRoutes } from './routes/health.ts'
import { registerProfileRoutes } from './routes/profiles.ts'
import { registerRampRoutes } from './routes/ramp.ts'
import { registerWalletRoutes } from './routes/wallets.ts'

export function buildApp(deps: AppDependencies): FastifyInstance {
  const http = deps.http ?? defaultHttpConfig()
  const app = Fastify({
    logger: deps.logger ?? false,
    // Fastify types trustProxy as string | boolean but hands it straight to
    // `proxy-addr`, which also accepts a hop count. Numbers work at runtime.
    trustProxy: http.trustProxy as string | boolean,
    bodyLimit: 64 * 1024,
  })

  // An empty allowlist disables cross-origin access entirely rather than
  // falling back to a wildcard, which would let any site call a payments API.
  void app.register(cors, {
    origin: http.corsOrigins.length === 0 ? false : http.corsOrigins,
    methods: ['GET', 'POST', 'PUT', 'OPTIONS'],
    allowedHeaders: ['authorization', 'content-type', 'idempotency-key', 'x-aevum-network', 'x-agent-key'],
    credentials: false,
    maxAge: 600,
    optionsSuccessStatus: 204,
  })

  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error instanceof AppError) {
      // The client can count down from this instead of guessing when the fixed
      // window rolls over. It is a hint, not a guarantee across instances.
      if (error.status === 429 && error.details !== undefined) {
        const retryAfter = (error.details as { retryAfterSeconds?: unknown }).retryAfterSeconds;
        if (typeof retryAfter === 'number' && retryAfter > 0) {
          reply.header('retry-after', String(Math.max(1, Math.ceil(retryAfter))))
        }
      }
      return reply.status(error.status).send({
        error: {
          code: error.code,
          message: error.message,
          ...(error.details === undefined ? {} : { details: error.details }),
        },
      })
    }

    if (error instanceof AuthError) {
      return reply.status(error.status).send({ error: { code: error.code, message: error.message } })
    }

    if (error instanceof WalletError) {
      return reply.status(error.status).send({ error: { code: error.code, message: error.message } })
    }

    if (isCardError(error)) {
      return reply.status(error.status).send({ error: { code: error.code, message: error.message } })
    }

    if (error instanceof AccountError) {
      return reply.status(error.status).send({ error: { code: error.code, message: error.message } })
    }

    // The wallet provider's own failures. A throttle is retryable and says so;
    // anything else is reported without leaking the vendor's wording, which is
    // written for operators and reads as noise to a customer.
    if (isIntegrationError(error)) {
      if (error.retryable) {
        return reply.status(503).send({
          error: {
            code: 'PROVIDER_BUSY',
            message: 'the wallet provider is busy; try again in a minute',
          },
        })
      }
      return reply.status(502).send({
        error: { code: 'PROVIDER_ERROR', message: 'the wallet provider refused the request' },
      })
    }

    // Raised by the repository layer when a key is replayed with a different
    // body. Mapped here once so no route has to remember to translate it.
    if (error instanceof IdempotencyConflictError) {
      return reply.status(409).send({
        error: {
          code: 'IDEMPOTENCY_KEY_REUSED',
          message: 'Idempotency-Key was reused with a different request body',
          details: { referenceId: error.referenceId },
        },
      })
    }

    // Malformed JSON and oversized bodies arrive here with a 4xx status.
    if (error.statusCode !== undefined && error.statusCode < 500) {
      return reply.status(error.statusCode).send({
        error: { code: 'BAD_REQUEST', message: 'malformed request' },
      })
    }

    // Vendor and driver messages can carry internal detail; they are logged, never returned.
    request.log.error({ err: error }, 'unhandled request error')
    return reply.status(500).send({ error: { code: 'INTERNAL_ERROR', message: 'internal error' } })
  })

  app.setNotFoundHandler((request, reply) => {
    return reply.status(404).send({
      error: { code: 'NOT_FOUND', message: `no route for ${request.method} ${request.url}` },
    })
  })

  registerHealthRoutes(app, deps)
  registerAuthRoutes(app, deps)
  registerProfileRoutes(app, deps)
  registerRampRoutes(app, deps)
  registerWalletRoutes(app, deps)
  registerAccountRoutes(app, deps)
  registerCardRoutes(app, deps)

  return app
}
