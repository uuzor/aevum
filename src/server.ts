import { createPayoutRequestService } from './accounts/requests.ts'
import { createAccountService } from './accounts/service.ts'
import { createAgentBudgetService } from './agents/service.ts'
import { createCardChain, loadCardChainConfig } from './cards/chain.ts'
import { createAgentCardService } from './cards/service.ts'
import { loadAuthConfig } from './auth/config.ts'
import { createAuthService } from './auth/service.ts'
import { connect } from './db/index.ts'
import { deleteExpiredNonces, deleteExpiredSessions } from './db/repositories/auth.ts'
import { buildApp } from './http/app.ts'
import { loadHttpConfig } from './http/config.ts'
import { createIntegrations } from './integrations/index.ts'
import { createProfileService } from './profiles/service.ts'
import { createRampService, loadRampConfig } from './ramp/index.ts'
import { createCeilingService } from './wallets/policy.ts'
import { createReserveFunder } from './wallets/funder.ts'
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
// The ceiling is what makes an automated payout safe, and the funder is what
// makes a new Stellar wallet able to hold anything at all. Both are optional in
// the service so a test can run without a vendor or a payer.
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
// Cards need deployed contracts and a payer for fees. Without both, the routes
// stay unregistered rather than answering with broken promises.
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

    // A wallet that became ready needs its reserve paid before it can be funded
    // with USDC, and its ceiling re-read because the vendor may have approved it.
    const operations = await wallets.refreshOperations(10)
    if (operations.funded > 0 || operations.reconciled > 0) {
      app.log.info(operations, 'wallet operations advanced')
    }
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
