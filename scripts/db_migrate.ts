// Applies pending migrations.
// Run: node --env-file=.env scripts/db_migrate.ts
import { connect, migrate } from '../src/db/index.ts'

const db = connect()

try {
  const result = await migrate(db)
  console.log(`applied: ${result.applied.join(', ') || 'none'}`)
  console.log(`skipped: ${result.skipped.join(', ') || 'none'}`)
} finally {
  await db.close()
}
