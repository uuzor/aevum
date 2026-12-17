import type { Queryable } from '../client.ts'
import type { ProviderEventRow } from '../types.ts'

export interface RecordEventInput {
  provider: 'fystack' | 'gaian'
  eventId: string
  eventType: string
  payload: unknown
}

export interface RecordedEvent {
  event: ProviderEventRow
  /** False means this delivery was already seen; the handler must not run again. */
  inserted: boolean
}

/**
 * Vendor webhooks are at-least-once. The UNIQUE pair is what makes a replayed
 * delivery harmless, and it is checked by the database rather than by a
 * read-then-write in application code, which would race.
 */
export async function recordProviderEvent(
  db: Queryable,
  input: RecordEventInput,
): Promise<RecordedEvent> {
  const inserted = await db.one<ProviderEventRow>(
    `INSERT INTO provider_events (provider, event_id, event_type, payload)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (provider, event_id) DO NOTHING
     RETURNING *`,
    [input.provider, input.eventId, input.eventType, JSON.stringify(input.payload)],
  )
  if (inserted !== null) return { event: inserted, inserted: true }

  const existing = await db.one<ProviderEventRow>(
    'SELECT * FROM provider_events WHERE provider = $1 AND event_id = $2',
    [input.provider, input.eventId],
  )
  return { event: existing!, inserted: false }
}

export async function markProviderEventProcessed(
  db: Queryable,
  id: string,
): Promise<ProviderEventRow | null> {
  const rows = await db.query<ProviderEventRow>(
    `UPDATE provider_events SET processed_at = COALESCE(processed_at, now())
      WHERE id = $1
      RETURNING *`,
    [id],
  )
  return rows[0] ?? null
}

export async function listUnprocessedProviderEvents(
  db: Queryable,
  limit = 100,
): Promise<ProviderEventRow[]> {
  return db.query<ProviderEventRow>(
    'SELECT * FROM provider_events WHERE processed_at IS NULL ORDER BY received_at ASC LIMIT $1',
    [limit],
  )
}
