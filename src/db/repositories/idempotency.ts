import { IdempotencyConflictError } from '../errors.ts'

export interface IdempotentRecord {
  request_hash: string
}

export interface Replay<T> {
  record: T
  replayed: boolean
}

/**
 * A stored row and an incoming request under the same key either describe the
 * same operation — in which case the caller gets the original record back — or
 * they do not, in which case returning anything would apply the wrong request.
 */
export function replayOrConflict<T extends IdempotentRecord>(
  record: T,
  requestHash: string,
  referenceId: string,
): Replay<T> {
  if (record.request_hash !== requestHash) throw new IdempotencyConflictError(referenceId)
  return { record, replayed: true }
}
