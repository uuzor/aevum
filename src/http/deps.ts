import type { AuthService } from '../auth/service.ts'
import type { Database } from '../db/client.ts'
import type { ProfileService } from '../profiles/service.ts'
import type { RampService } from '../ramp/service.ts'
import type { WalletService } from '../wallets/service.ts'
import type { HttpConfig } from './config.ts'

export interface AppDependencies {
  db: Database
  auth: AuthService
  profiles: ProfileService
  ramp: RampService
  wallets: WalletService
  logger?: boolean
  /** Defaults to a deny-all CORS policy and loopback-only proxy trust. */
  http?: HttpConfig
}
