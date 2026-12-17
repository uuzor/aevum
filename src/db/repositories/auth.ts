import type { Queryable } from '../client.ts'
import type { AuthNonceRow, SessionRow } from '../types.ts'

export async function createSession(
  db: Queryable,
  input: { id: string; address: string; expiresAt: Date },
): Promise<SessionRow> {
  const rows = await db.query<SessionRow>(
    'INSERT INTO sessions (id, address, expires_at) VALUES ($1, $2, $3) RETURNING *',
    [input.id, input.address, input.expiresAt],
  )
  return rows[0]!
}

/** A refresh token is only good while its session is neither revoked nor expired. */
export async function findLiveSession(
  db: Queryable,
  id: string,
): Promise<SessionRow | null> {
  return db.one<SessionRow>(
    `SELECT * FROM sessions
      WHERE id = $1 AND revoked_at IS NULL AND expires_at > now()`,
    [id],
  )
}

export async function revokeSession(db: Queryable, id: string): Promise<SessionRow | null> {
  const rows = await db.query<SessionRow>(
    `UPDATE sessions SET revoked_at = now()
      WHERE id = $1 AND revoked_at IS NULL
      RETURNING *`,
    [id],
  )
  return rows[0] ?? null
}

export async function deleteExpiredSessions(db: Queryable): Promise<number> {
  const rows = await db.query<{ id: string }>(
    'DELETE FROM sessions WHERE expires_at < now() - interval \'1 day\' RETURNING id',
  )
  return rows.length
}

export async function createNonce(
  db: Queryable,
  input: { address: string; nonce: string; expiresAt: Date; message: string; purpose: string },
): Promise<AuthNonceRow> {
  const rows = await db.query<AuthNonceRow>(
    `INSERT INTO auth_nonces (address, nonce, expires_at, message, purpose)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING *`,
    [input.address, input.nonce, input.expiresAt, input.message, input.purpose],
  )
  return rows[0]!
}

export interface NonceLookupRow extends AuthNonceRow {
  /** Decided by Postgres, so the check uses the same clock that stored the row. */
  is_live: boolean
}

/** Returns expired rows too, so the caller can tell "expired" from "never issued". */
export async function findNonce(
  db: Queryable,
  input: { address: string; nonce: string },
): Promise<NonceLookupRow | null> {
  return db.one<NonceLookupRow>(
    `SELECT address, nonce, expires_at, message, purpose, (expires_at > now()) AS is_live
       FROM auth_nonces
      WHERE address = $1 AND nonce = $2`,
    [input.address, input.nonce],
  )
}

/**
 * Single statement, so two concurrent verifications cannot both consume the
 * same nonce. Call this only after the signature checks out: consuming on
 * failure would let anyone lock a user out by burning their nonces.
 */
export async function consumeNonce(
  db: Queryable,
  input: { address: string; nonce: string },
): Promise<AuthNonceRow | null> {
  return db.one<AuthNonceRow>(
    `DELETE FROM auth_nonces
      WHERE address = $1 AND nonce = $2 AND expires_at > now()
      RETURNING *`,
    [input.address, input.nonce],
  )
}

export async function deleteExpiredNonces(db: Queryable): Promise<number> {
  const rows = await db.query<{ nonce: string }>(
    'DELETE FROM auth_nonces WHERE expires_at < now() RETURNING nonce',
  )
  return rows.length
}
