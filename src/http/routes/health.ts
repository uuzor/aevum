import type { FastifyInstance } from 'fastify'
import type { AppDependencies } from '../deps.ts'

export function registerHealthRoutes(app: FastifyInstance, deps: AppDependencies): void {
  app.get('/health', async (_request, reply) => {
    try {
      await deps.db.query('SELECT 1')
      return { status: 'ok', database: 'up', commit: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? 'local' }
    } catch {
      return reply.status(503).send({ status: 'degraded', database: 'down' })
    }
  })
}
