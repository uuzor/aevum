export { createDatabase } from './client.ts'
export type { Database, DatabaseOptions, Queryable } from './client.ts'
export { DatabaseConfigError, loadDatabaseUrl } from './config.ts'
export {
  IdempotencyConflictError,
  hashRequest,
  isCheckViolation,
  isForeignKeyViolation,
  isUniqueViolation,
} from './errors.ts'
export { migrate } from './migrate.ts'
export type { MigrationResult } from './migrate.ts'
export * from './repositories/auth.ts'
export * from './repositories/events.ts'
export * from './repositories/idempotency.ts'
export * from './repositories/payout_accounts.ts'
export * from './repositories/profiles.ts'
export * from './repositories/ramp.ts'
export * from './repositories/wallets.ts'
export * from './repositories/withdrawals.ts'
export type * from './types.ts'

import { createDatabase, type Database } from './client.ts'
import { loadDatabaseUrl } from './config.ts'

export function connect(env: NodeJS.ProcessEnv = process.env): Database {
  return createDatabase({ connectionString: loadDatabaseUrl(env) })
}
