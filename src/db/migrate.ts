import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Database } from './client.ts'

const MIGRATIONS_DIR = join(import.meta.dirname, 'migrations')

export interface MigrationResult {
  applied: string[]
  skipped: string[]
}

/**
 * Applies every `.sql` file in `migrations/` in filename order, once. Each file
 * runs inside its own transaction together with its bookkeeping row, so a
 * half-applied migration can never be recorded as done.
 */
export async function migrate(db: Database): Promise<MigrationResult> {
  await db.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name        TEXT PRIMARY KEY,
      applied_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `)

  const files = (await readdir(MIGRATIONS_DIR)).filter((name) => name.endsWith('.sql')).sort()
  const done = new Set(
    (await db.query<{ name: string }>('SELECT name FROM schema_migrations')).map((row) => row.name),
  )

  const result: MigrationResult = { applied: [], skipped: [] }

  for (const file of files) {
    if (done.has(file)) {
      result.skipped.push(file)
      continue
    }

    const sql = await readFile(join(MIGRATIONS_DIR, file), 'utf8')
    await db.transaction(async (tx) => {
      await tx.query(sql)
      await tx.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file])
    })
    result.applied.push(file)
  }

  return result
}
