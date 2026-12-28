/**
 * Vercel entry: the same Fastify app that `src/server.ts` runs on a box.
 *
 * Two things differ from the long-running server. There is no `listen`, because
 * the platform owns the socket and hands us one request at a time. And the
 * background intervals are gone: a serverless instance is frozen between
 * requests, so a timer that means "every 15 seconds" may fire once an hour.
 *
 * So the two jobs those timers did move to where they still work — expired
 * nonces and sessions are swept, and pending Fystack wallets are settled, on
 * request, at most once a minute per instance. A wallet that is still pending
 * therefore resolves on the next request rather than on a clock, which is what
 * the client was waiting for anyway.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { FastifyInstance } from 'fastify'
import { createPayoutRequestService } from '../src/accounts/requests.ts'
import { createAccountService } from '../src/accounts/service.ts'
import { createAgentBudgetService } from '../src/agents/service.ts'
import { createCardChain, loadCardChainConfig } from '../src/cards/chain.ts'
import { createAgentCardService } from '../src/cards/service.ts'
import { loadAuthConfig } from '../src/auth/config.ts'
import { createAuthService } from '../src/auth/service.ts'
import { connect } from '../src/db/index.ts'
import type { Database } from '../src/db/index.ts'
import { deleteExpiredNonces, deleteExpiredSessions } from '../src/db/repositories/auth.ts'
import { buildApp } from '../src/http/app.ts'
import { loadHttpConfig } from '../src/http/config.ts'
import { createIntegrations } from '../src/integrations/index.ts'
import { createProfileService } from '../src/profiles/service.ts'
import { createRampService, loadRampConfig } from '../src/ramp/index.ts'
import { createReserveFunder } from '../src/wallets/funder.ts'
import { createCeilingService } from '../src/wallets/policy.ts'
import { createWalletService } from '../src/wallets/service.ts'
import type { WalletService } from '../src/wallets/service.ts'

const MAINTENANCE_INTERVAL_MS = 60_000

interface Booted {
  app: FastifyInstance
  db: Database
  wallets: WalletService
}

let booted: Promise<Booted> | null = null
let lastMaintenance = 0

async function boot(): Promise<Booted> {
  const db = connect()
  const auth = createAuthService({ db, config: loadAuthConfig() })
  const profiles = createProfileService({ db })
  const integrations = createIntegrations()
  const ramp = createRampService({
    db,
    gaian: integrations.gaian,
    auth,
    kycCallbackUrl: loadRampConfig().kycCallbackUrl,
  })
  const ceilings = createCeilingService({
    db,
    fystack: integrations.fystack,
    ...(process.env.FYSTACK_APPROVAL_GROUP_ID === undefined
      ? {}
      : { approvalGroupId: process.env.FYSTACK_APPROVAL_GROUP_ID }),
  })
  const funder = createReserveFunder({ db })
  const wallets = createWalletService({ db, fystack: integrations.fystack, ceilings, funder })
  const accounts = createAccountService({ db, wallets, ceilings })
  const payoutRequests = createPayoutRequestService({ db, accounts })
  const agents = createAgentBudgetService({ db, fystack: integrations.fystack })
  // Cards need deployed contracts and a payer for fees. Without both the routes
  // stay unregistered rather than answering with broken promises — the same
  // rule the long-running server uses, so Vercel and a box cannot drift.
  const cardChainConfig = loadCardChainConfig()
  const cards =
    cardChainConfig === null
      ? undefined
      : createAgentCardService({ db, chain: createCardChain(cardChainConfig) })
  const app = buildApp({
    db,
    auth,
    profiles,
    ramp,
    wallets,
    accounts,
    payoutRequests,
    ceilings,
    agents,
    ...(cards === undefined ? {} : { cards }),
    http: loadHttpConfig(),
    logger: true,
  })
  await app.ready()
  return { app, db, wallets }
}

async function getApp(): Promise<Booted> {
  if (booted === null) {
    booted = boot().catch((error: unknown) => {
      // A rejected memo would poison the instance for its whole lifetime, so
      // clear it and let the next request try again.
      booted = null
      throw error
    })
  }
  return booted
}

export default async function handler(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const { app, db, wallets } = await getApp()
  void maintain(db, wallets)
  app.server.emit('request', request, response)
}

async function maintain(db: Database, wallets: WalletService): Promise<void> {
  const now = Date.now()
  if (now - lastMaintenance < MAINTENANCE_INTERVAL_MS) return
  lastMaintenance = now

  // Housekeeping must never fail a request, so both steps swallow.
  try {
    await wallets.refreshPendingWallets(10)
  } catch {}
  try {
    await deleteExpiredNonces(db)
    await deleteExpiredSessions(db)
  } catch {}
}
