import type { FastifyInstance } from 'fastify'
import { requireBearer } from '../bearer.ts'
import type { AppDependencies } from '../deps.ts'
import { ValidationError } from '../errors.ts'
import { createRateLimiter, enforceRateLimit } from '../rate-limit.ts'
import { asObject } from '../validate.ts'

const WINDOW_MS = 5 * 60 * 1000

export function registerProfileRoutes(app: FastifyInstance, deps: AppDependencies): void {
  // A save-on-blur form can legitimately write several times a minute.
  const updatePerOwner = createRateLimiter({ limit: 30, windowMs: WINDOW_MS })
  // Username lookup resolves a name to an address, so it is an enumeration
  // surface; the limit is generous for a client and tedious for a scraper.
  const lookupPerIp = createRateLimiter({ limit: 60, windowMs: WINDOW_MS })

  app.put('/profiles/me', async (request) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    enforceRateLimit(updatePerOwner, `owner:${session.address}`)

    const body = request.body === undefined || request.body === null ? {} : asObject(request.body)

    return {
      profile: await deps.profiles.update(session.address, {
        username: readNullableString(body, 'username'),
        avatarUrl: readNullableString(body, 'avatarUrl'),
      }),
    }
  })

  app.get('/profiles/:username', async (request) => {
    await deps.auth.authenticate(requireBearer(request.headers.authorization))
    enforceRateLimit(lookupPerIp, `ip:${request.ip}`)

    const params = request.params as { username: string }
    return { profile: await deps.profiles.byUsername(params.username) }
  })
}

/** Absent leaves the field alone; explicit `null` clears it. */
function readNullableString(
  source: Record<string, unknown>,
  field: string,
): string | null | undefined {
  if (!(field in source)) return undefined
  const value = source[field]
  if (value === null) return null
  if (typeof value !== 'string') {
    throw new ValidationError(field, `${field} must be a string or null`)
  }
  return value
}
