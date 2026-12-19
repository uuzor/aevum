import { AppError } from './errors.ts'

export interface RateLimiter {
  check(key: string): { allowed: boolean; retryAfterSeconds: number }
}

/**
 * Fixed-window limiter held in process memory. That is enough to blunt
 * credential stuffing against `/auth/*` on a single instance; behind more than
 * one instance each replica counts separately, and a shared store would be
 * needed for a hard global limit.
 */
export function createRateLimiter(options: {
  limit: number
  windowMs: number
  maxKeys?: number
}): RateLimiter {
  const hits = new Map<string, { count: number; resetAt: number }>()
  const maxKeys = options.maxKeys ?? 10_000

  return {
    check(key: string) {
      const now = Date.now()
      if (hits.size > maxKeys) sweep(hits, now)

      const entry = hits.get(key)
      if (entry === undefined || entry.resetAt <= now) {
        hits.set(key, { count: 1, resetAt: now + options.windowMs })
        return { allowed: true, retryAfterSeconds: 0 }
      }

      entry.count += 1
      if (entry.count > options.limit) {
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
        }
      }
      return { allowed: true, retryAfterSeconds: 0 }
    },
  }
}

export function enforceRateLimit(limiter: RateLimiter, key: string): void {
  const result = limiter.check(key)
  if (!result.allowed) {
    throw new AppError(429, 'RATE_LIMITED', 'too many requests', {
      retryAfterSeconds: result.retryAfterSeconds,
    })
  }
}

function sweep(hits: Map<string, { count: number; resetAt: number }>, now: number): void {
  for (const [key, entry] of hits) {
    if (entry.resetAt <= now) hits.delete(key)
  }
}
