import { loadAuthConfig } from './auth/config.ts'
import { createAuthService } from './auth/service.ts'
import { connect } from './db/index.ts'
import { deleteExpiredNonces, deleteExpiredSessions } from './db/repositories/auth.ts'
import { buildApp } from './http/app.ts'
import { loadHttpConfig } from './http/config.ts'
import { createIntegrations } from './integrations/index.ts'
import { createProfileService } from './profiles/service.ts'
import { createRampService, loadRampConfig } from './ramp/index.ts'
import { createWalletService } from './wallets/service.ts'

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
const wallets = createWalletService({ db, fystack: integrations.fystack })
const app = buildApp({ db, auth, profiles, ramp, wallets, http: loadHttpConfig(), logger: true })

const port = Number(process.env.PORT ?? 3001)
await app.listen({ port, host: '0.0.0.0' })

// Nonces live for five minutes and are only deleted when consumed, so an
// abandoned sign-in leaves a row behind. Sweeping here keeps the table bounded
// without putting cleanup work on the request path.
const sweeper = setInterval(() => {
  void sweep()
}, 10 * 60 * 1000)
sweeper.unref()

async function sweep(): Promise<void> {
  try {
    const nonces = await deleteExpiredNonces(db)
    const sessions = await deleteExpiredSessions(db)
    if (nonces + sessions > 0) app.log.info({ nonces, sessions }, 'purged expired auth rows')
  } catch (error) {
    app.log.warn({ err: error }, 'auth sweep failed')
  }
}

// Fystack creates wallets asynchronously and only exposes an address once
// creation reports success, so a pending row needs someone to go and look.
const walletPoller = setInterval(() => {
  void settleWallets()
}, 15 * 1000)
walletPoller.unref()

async function settleWallets(): Promise<void> {
  try {
    const settled = await wallets.refreshPendingWallets(10)
    if (settled > 0) app.log.info({ settled }, 'wallets became ready')
  } catch (error) {
    app.log.warn({ err: error }, 'wallet poll failed')
  }
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void shutdown(signal)
  })
}

async function shutdown(signal: string): Promise<void> {
  app.log.info({ signal }, 'shutting down')
  clearInterval(sweeper)
  clearInterval(walletPoller)
  await app.close()
  await db.close()
  process.exit(0)
}
