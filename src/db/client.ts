import { Pool } from 'pg'
import type { PoolClient, QueryResultRow } from 'pg'

export interface DatabaseOptions {
  connectionString: string
  max?: number
  idleTimeoutMs?: number
  connectionTimeoutMs?: number
}

export interface Queryable {
  query<T extends QueryResultRow>(text: string, values?: readonly unknown[]): Promise<T[]>
  one<T extends QueryResultRow>(text: string, values?: readonly unknown[]): Promise<T | null>
}

export interface Database extends Queryable {
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>
  close(): Promise<void>
}

/**
 * Neon hands out URLs carrying libpq parameters (`sslmode`, `channel_binding`)
 * that node-postgres reads differently or ignores, and its `require` handling is
 * on a deprecation path that will weaken to libpq semantics. Decomposing the URL
 * and setting TLS explicitly keeps the behaviour the same after that change.
 *
 * `sslmode=disable` is honoured because it is the only way to reach a server
 * that has no TLS at all, such as the Postgres a test run starts locally. Every
 * other value, and its absence, keeps TLS on: every hosted URL this is pointed
 * at requires it, so an unqualified URL must not silently downgrade.
 */
function parseConnectionString(connectionString: string) {
  const url = new URL(connectionString)
  const sslDisabled = url.searchParams.get('sslmode') === 'disable'
  return {
    host: url.hostname,
    port: url.port === '' ? 5432 : Number(url.port),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: url.pathname.replace(/^\//, ''),
    ssl: sslDisabled ? false : { rejectUnauthorized: false },
  }
}

function wrapQueryable(run: (text: string, values: readonly unknown[]) => Promise<QueryResultRow[]>): Queryable {
  return {
    query: async <T extends QueryResultRow>(text: string, values: readonly unknown[] = []) =>
      (await run(text, values)) as T[],

    async one<T extends QueryResultRow>(text: string, values: readonly unknown[] = []) {
      const rows = (await run(text, values)) as T[]
      return rows.length === 0 ? null : (rows[0] as T)
    },
  }
}

export function createDatabase(options: DatabaseOptions): Database {
  const pool = new Pool({
    ...parseConnectionString(options.connectionString),
    max: options.max ?? 10,
    idleTimeoutMillis: options.idleTimeoutMs ?? 30_000,
    connectionTimeoutMillis: options.connectionTimeoutMs ?? 10_000,
  })

  const base = wrapQueryable(async (text, values) => {
    const result = await pool.query(text, values as unknown[])
    return result.rows
  })

  return {
    ...base,

    async transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
      const client = await pool.connect()
      const tx = wrapQueryable(async (text, values) => {
        const result = await client.query(text, values as unknown[])
        return result.rows
      })

      try {
        await client.query('BEGIN')
        const result = await fn(tx)
        await client.query('COMMIT')
        return result
      } catch (error) {
        await rollback(client)
        throw error
      } finally {
        client.release()
      }
    },

    async close(): Promise<void> {
      await pool.end()
    },
  }
}

async function rollback(client: PoolClient): Promise<void> {
  try {
    await client.query('ROLLBACK')
  } catch {
    // The connection is already unusable; surfacing this would mask the real error.
  }
}
