import type { Network } from '../../network.ts'
import type { Queryable } from '../client.ts'
import { isUniqueViolation } from '../errors.ts'
import type { WalletRow } from '../types.ts'
import { replayOrConflict, type Replay } from './idempotency.ts'

export interface CreateWalletInput {
  ownerAddress: string
  network: Network
  /** Null until Fystack confirms creation. */
  fystackWalletId: string | null
  address?: string | null
  referenceId: string
  requestHash: string
  chain?: string
  label?: string | null
  walletType?: 'mpc' | 'hd_mpc' | 'standard'
  status?: 'pending' | 'ready' | 'failed'
}

export async function findWalletByReference(
  db: Queryable,
  ownerAddress: string,
  referenceId: string,
  network: Network,
): Promise<WalletRow | null> {
  return db.one<WalletRow>(
    'SELECT * FROM wallets WHERE owner_address = $1 AND reference_id = $2 AND network = $3',
    [ownerAddress, referenceId, network],
  )
}

export async function createWalletIdempotent(
  db: Queryable,
  input: CreateWalletInput,
): Promise<Replay<WalletRow>> {
  const existing = await findWalletByReference(
    db,
    input.ownerAddress,
    input.referenceId,
    input.network,
  )
  if (existing !== null) return replayOrConflict(existing, input.requestHash, input.referenceId)

  try {
    const rows = await db.query<WalletRow>(
      `INSERT INTO wallets
         (owner_address, fystack_wallet_id, address, chain, label, wallet_type, status, reference_id, request_hash, network)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING *`,
      [
        input.ownerAddress,
        input.fystackWalletId,
        input.address ?? null,
        input.chain ?? 'stellar',
        input.label ?? null,
        input.walletType ?? 'mpc',
        input.status ?? 'ready',
        input.referenceId,
        input.requestHash,
        input.network,
      ],
    )
    return { record: rows[0]!, replayed: false }
  } catch (error) {
    // Two concurrent retries can both miss the pre-check; the UNIQUE constraint decides.
    if (!isUniqueViolation(error, 'wallets_owner_network_reference_key')) throw error
    const raced = await findWalletByReference(
      db,
      input.ownerAddress,
      input.referenceId,
      input.network,
    )
    if (raced === null) throw error
    return replayOrConflict(raced, input.requestHash, input.referenceId)
  }
}

export async function listWalletsForOwner(
  db: Queryable,
  ownerAddress: string,
  network: Network,
): Promise<WalletRow[]> {
  return db.query<WalletRow>(
    'SELECT * FROM wallets WHERE owner_address = $1 AND network = $2 ORDER BY created_at DESC',
    [ownerAddress, network],
  )
}

/** Every `/wallets/:id/*` route resolves through here so an id can never cross owners. */
export async function findWalletForOwner(
  db: Queryable,
  id: string,
  ownerAddress: string,
  network: Network,
): Promise<WalletRow | null> {
  return db.one<WalletRow>(
    'SELECT * FROM wallets WHERE id = $1 AND owner_address = $2 AND network = $3',
    [id, ownerAddress, network],
  )
}

export async function findWalletByFystackId(
  db: Queryable,
  fystackWalletId: string,
): Promise<WalletRow | null> {
  return db.one<WalletRow>('SELECT * FROM wallets WHERE fystack_wallet_id = $1', [fystackWalletId])
}

export async function updateWalletStatus(
  db: Queryable,
  input: { fystackWalletId: string; status: 'pending' | 'ready' | 'failed'; address?: string },
): Promise<WalletRow | null> {
  const rows = await db.query<WalletRow>(
    `UPDATE wallets
        SET status = $2, address = COALESCE($3, address)
      WHERE fystack_wallet_id = $1
      RETURNING *`,
    [input.fystackWalletId, input.status, input.address ?? null],
  )
  return rows[0] ?? null
}

/**
 * Keyed by our own id, because a reservation has no provider id yet. `COALESCE`
 * keeps a known address when a later poll cannot read one.
 */
export async function updateWalletFromProvider(
  db: Queryable,
  input: {
    id: string
    fystackWalletId?: string
    address?: string
    status: 'pending' | 'ready' | 'failed'
  },
): Promise<WalletRow | null> {
  const rows = await db.query<WalletRow>(
    `UPDATE wallets
        SET status = $2,
            fystack_wallet_id = COALESCE($3, fystack_wallet_id),
            address = COALESCE($4, address)
      WHERE id = $1
      RETURNING *`,
    [input.id, input.status, input.fystackWalletId ?? null, input.address ?? null],
  )
  return rows[0] ?? null
}

/**
 * Only for releasing a reservation that never reached Fystack. A wallet the
 * provider knows about is kept whatever its status, because its id may already
 * be referenced.
 */
export async function deleteWalletById(db: Queryable, id: string): Promise<boolean> {
  const rows = await db.query<{ id: string }>('DELETE FROM wallets WHERE id = $1 RETURNING id', [id])
  return rows.length > 0
}

/** Feeds the creation poller; a wallet leaves this set once Fystack confirms it. */
export async function listPendingWallets(db: Queryable, limit = 20): Promise<WalletRow[]> {
  return db.query<WalletRow>(
    `SELECT * FROM wallets WHERE status = 'pending' ORDER BY created_at ASC LIMIT $1`,
    [limit],
  )
}
