import type { Database, Queryable } from '../client.ts'
import type { PayoutAccountRow } from '../types.ts'

export interface SavePayoutAccountInput {
  ownerAddress: string
  country: string
  bankCode: string
  accountNumber: string
  beneficiaryName?: string | null
  isDefault?: boolean
}

/**
 * Saving the same account twice updates the name rather than failing: a user
 * re-adding an account they already saved is not an error, and the unique key
 * is what makes that safe under two concurrent requests.
 *
 * `xmax = 0` is the tell for "this row was inserted, not updated" — Postgres
 * sets a non-zero transaction id on an updated tuple but returns nothing that
 * says which happened, and the route reports 201 vs 200 from it.
 */
export async function savePayoutAccount(
  db: Queryable,
  input: SavePayoutAccountInput,
): Promise<{ row: PayoutAccountRow; created: boolean }> {
  const rows = await db.query<PayoutAccountRow & { created: boolean }>(
    `INSERT INTO payout_accounts (owner_address, country, bank_code, account_number, beneficiary_name)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (owner_address, country, bank_code, account_number) DO UPDATE
       SET beneficiary_name = COALESCE(EXCLUDED.beneficiary_name, payout_accounts.beneficiary_name),
           updated_at = now()
     RETURNING *, (xmax = 0) AS created`,
    [
      input.ownerAddress,
      input.country,
      input.bankCode,
      input.accountNumber,
      input.beneficiaryName ?? null,
    ],
  )
  const row = rows[0]!
  return { row, created: row.created }
}

export async function listPayoutAccounts(
  db: Queryable,
  ownerAddress: string,
): Promise<PayoutAccountRow[]> {
  return db.query<PayoutAccountRow>(
    `SELECT * FROM payout_accounts WHERE owner_address = $1
     ORDER BY is_default DESC, created_at DESC`,
    [ownerAddress],
  )
}

export async function findPayoutAccount(
  db: Queryable,
  id: string,
  ownerAddress: string,
): Promise<PayoutAccountRow | null> {
  return db.one<PayoutAccountRow>(
    'SELECT * FROM payout_accounts WHERE id = $1 AND owner_address = $2',
    [id, ownerAddress],
  )
}

export async function findDefaultPayoutAccount(
  db: Queryable,
  ownerAddress: string,
): Promise<PayoutAccountRow | null> {
  return db.one<PayoutAccountRow>(
    'SELECT * FROM payout_accounts WHERE owner_address = $1 AND is_default',
    [ownerAddress],
  )
}

export async function deletePayoutAccount(
  db: Queryable,
  id: string,
  ownerAddress: string,
): Promise<boolean> {
  const rows = await db.query<{ id: string }>(
    'DELETE FROM payout_accounts WHERE id = $1 AND owner_address = $2 RETURNING id',
    [id, ownerAddress],
  )
  return rows.length > 0
}

/**
 * Promoting an account is two statements in one transaction, and the order
 * matters: the partial unique index allows one default per owner, so clearing
 * the old one first is what keeps the second statement from violating it.
 */
export async function setDefaultPayoutAccount(
  db: Database,
  id: string,
  ownerAddress: string,
): Promise<PayoutAccountRow | null> {
  return db.transaction(async (tx) => {
    const target = await findPayoutAccount(tx, id, ownerAddress)
    if (target === null) return null

    await tx.query(
      'UPDATE payout_accounts SET is_default = false WHERE owner_address = $1 AND is_default AND id <> $2',
      [ownerAddress, id],
    )
    const rows = await tx.query<PayoutAccountRow>(
      'UPDATE payout_accounts SET is_default = true, updated_at = now() WHERE id = $1 RETURNING *',
      [id],
    )
    return rows[0] ?? null
  })
}
