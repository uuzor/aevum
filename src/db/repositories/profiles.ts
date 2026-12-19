import type { Queryable } from '../client.ts'
import type { ProfileRow } from '../types.ts'

/** Called on first successful `/auth/verify`; every other table references this row. */
export async function upsertProfile(db: Queryable, address: string): Promise<ProfileRow> {
  const rows = await db.query<ProfileRow>(
    `INSERT INTO profiles (address) VALUES ($1)
     ON CONFLICT (address) DO UPDATE SET address = EXCLUDED.address
     RETURNING *`,
    [address],
  )
  return rows[0]!
}

export async function findProfile(db: Queryable, address: string): Promise<ProfileRow | null> {
  return db.one<ProfileRow>('SELECT * FROM profiles WHERE address = $1', [address])
}

export async function findProfileByUsername(
  db: Queryable,
  username: string,
): Promise<ProfileRow | null> {
  return db.one<ProfileRow>('SELECT * FROM profiles WHERE username = $1', [username])
}

export interface ProfileUpdate {
  username?: string | null
  avatarUrl?: string | null
}

export async function updateProfile(
  db: Queryable,
  address: string,
  update: ProfileUpdate,
): Promise<ProfileRow | null> {
  const values: unknown[] = [address]
  const assignments: string[] = []

  if (update.username !== undefined) {
    values.push(update.username)
    assignments.push(`username = $${values.length}`)
  }
  if (update.avatarUrl !== undefined) {
    values.push(update.avatarUrl)
    assignments.push(`avatar_url = $${values.length}`)
  }
  if (assignments.length === 0) return findProfile(db, address)

  const rows = await db.query<ProfileRow>(
    `UPDATE profiles SET ${assignments.join(', ')} WHERE address = $1 RETURNING *`,
    values,
  )
  return rows[0] ?? null
}
