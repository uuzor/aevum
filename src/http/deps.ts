import type { PayoutRequestService } from '../accounts/requests.ts'
import type { AccountService } from '../accounts/service.ts'
import type { AgentBudgetService } from '../agents/service.ts'
import type { AgentCardService } from '../cards/service.ts'
import type { AuthService } from '../auth/service.ts'
import type { Database } from '../db/client.ts'
import type { ProfileService } from '../profiles/service.ts'
import type { RampService } from '../ramp/service.ts'
import type { CeilingService } from '../wallets/policy.ts'
import type { WalletService } from '../wallets/service.ts'
import type { HttpConfig } from './config.ts'

export interface AppDependencies {
  db: Database
  auth: AuthService
  profiles: ProfileService
  ramp: RampService
  wallets: WalletService
  /** Optional so a narrow test can build the app without the account layer. */
  accounts?: AccountService
  /** Family approvals. Optional for the same reason as `accounts`. */
  payoutRequests?: PayoutRequestService
  ceilings?: CeilingService
  agents?: AgentBudgetService
  /** Smart-account cards for agents. Optional: it needs a funded testnet payer. */
  cards?: AgentCardService
  logger?: boolean
  /** Defaults to a deny-all CORS policy and loopback-only proxy trust. */
  http?: HttpConfig
}
