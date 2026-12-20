import type { Network } from '../../network.ts'
import type { Queryable } from '../client.ts'
import type {
  AccountLedgerRow,
  AccountLimitsRow,
  AccountMemberRow,
  AccountRow,
  AccountWalletRow,
} from '../types.ts'

export async function createAccount(
  db: Queryable,
  input: { ownerAddress: string; name: string; kind: 'household' | 'team' },
): Promise<AccountRow> {
  const rows = await db.query<AccountRow>(
    `INSERT INTO accounts (owner_address, name, kind) VALUES ($1, $2, $3) RETURNING *`,
    [input.ownerAddress, input.name, input.kind],
  )
  return rows[0]!
}

export async function listAccountsForOwner(db: Queryable, ownerAddress: string): Promise<AccountRow[]> {
  return db.query<AccountRow>(
    'SELECT * FROM accounts WHERE owner_address = $1 ORDER BY created_at DESC',
    [ownerAddress],
  )
}

/**
 * Resolved through membership, so a spender on someone else's account can read
 * it. Authorisation is decided by the caller, which knows the required role.
 */
export async function findAccountForMember(
  db: Queryable,
  accountId: string,
  memberAddress: string,
): Promise<AccountRow | null> {
  return db.one<AccountRow>(
    `SELECT a.* FROM accounts a
       JOIN account_members m ON m.account_id = a.id
      WHERE a.id = $1 AND m.member_address = $2`,
    [accountId, memberAddress],
  )
}

export async function findAccountById(db: Queryable, accountId: string): Promise<AccountRow | null> {
  return db.one<AccountRow>('SELECT * FROM accounts WHERE id = $1', [accountId])
}

export async function addMember(
  db: Queryable,
  input: { accountId: string; memberAddress: string; role: string },
): Promise<AccountMemberRow> {
  const rows = await db.query<AccountMemberRow>(
    `INSERT INTO account_members (account_id, member_address, role)
     VALUES ($1, $2, $3)
     ON CONFLICT (account_id, member_address) DO UPDATE SET role = EXCLUDED.role
     RETURNING *`,
    [input.accountId, input.memberAddress, input.role],
  )
  return rows[0]!
}

export async function listMembers(db: Queryable, accountId: string): Promise<AccountMemberRow[]> {
  return db.query<AccountMemberRow>(
    `SELECT * FROM account_members WHERE account_id = $1
      ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'approver' THEN 1 WHEN 'spender' THEN 2 ELSE 3 END`,
    [accountId],
  )
}

export async function findMember(
  db: Queryable,
  accountId: string,
  memberAddress: string,
): Promise<AccountMemberRow | null> {
  return db.one<AccountMemberRow>(
    'SELECT * FROM account_members WHERE account_id = $1 AND member_address = $2',
    [accountId, memberAddress],
  )
}

export async function removeMember(db: Queryable, accountId: string, memberId: string): Promise<boolean> {
  const rows = await db.query<{ id: string }>(
    'DELETE FROM account_members WHERE account_id = $1 AND id = $2 RETURNING id',
    [accountId, memberId],
  )
  return rows.length > 0
}

export async function upsertLimits(
  db: Queryable,
  input: {
    accountId: string
    perTransactionUsd: number
    dailyUsd: number
    hourlyCount: number
    assets: string[]
  },
): Promise<AccountLimitsRow> {
  const rows = await db.query<AccountLimitsRow>(
    `INSERT INTO account_limits (account_id, per_transaction_usd, daily_usd, hourly_count, assets)
     VALUES ($1, $2, $3, $4, $5::jsonb)
     ON CONFLICT (account_id) DO UPDATE SET
       per_transaction_usd = EXCLUDED.per_transaction_usd,
       daily_usd = EXCLUDED.daily_usd,
       hourly_count = EXCLUDED.hourly_count,
       assets = EXCLUDED.assets,
       updated_at = now()
     RETURNING *`,
    [input.accountId, input.perTransactionUsd, input.dailyUsd, input.hourlyCount, JSON.stringify(input.assets)],
  )
  return rows[0]!
}

export async function findLimits(db: Queryable, accountId: string): Promise<AccountLimitsRow | null> {
  return db.one<AccountLimitsRow>('SELECT * FROM account_limits WHERE account_id = $1', [accountId])
}

export async function attachWallet(
  db: Queryable,
  input: { accountId: string; walletId: string; label: string | null },
): Promise<AccountWalletRow> {
  const rows = await db.query<AccountWalletRow>(
    `INSERT INTO account_wallets (account_id, wallet_id, label) VALUES ($1, $2, $3) RETURNING *`,
    [input.accountId, input.walletId, input.label],
  )
  return rows[0]!
}

export async function listAccountWallets(db: Queryable, accountId: string): Promise<AccountWalletRow[]> {
  return db.query<AccountWalletRow>(
    'SELECT * FROM account_wallets WHERE account_id = $1 ORDER BY created_at ASC',
    [accountId],
  )
}

export async function recordLedger(
  db: Queryable,
  input: {
    accountId: string
    walletId: string | null
    kind: 'top_up' | 'payout' | 'reserve' | 'fee'
    amount: string
    asset: string
    /** What the movement was worth when it happened. Required for payouts. */
    amountUsd?: number | null
    reference: string | null
    actor: string | null
    memo: string | null
  },
): Promise<AccountLedgerRow> {
  const rows = await db.query<AccountLedgerRow>(
    `INSERT INTO account_ledger (account_id, wallet_id, kind, amount, asset, amount_usd, reference, actor, memo)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
    [
      input.accountId,
      input.walletId,
      input.kind,
      input.amount,
      input.asset,
      input.amountUsd ?? null,
      input.reference,
      input.actor,
      input.memo,
    ],
  )
  return rows[0]!
}

export async function listLedger(
  db: Queryable,
  accountId: string,
  limit = 50,
): Promise<AccountLedgerRow[]> {
  return db.query<AccountLedgerRow>(
    'SELECT * FROM account_ledger WHERE account_id = $1 ORDER BY created_at DESC LIMIT $2',
    [accountId, limit],
  )
}

/**
 * What the product layer has already allowed in the last 24 hours. This is our
 * own number, used to refuse before the vendor's ceiling has to; it is not a
 * substitute for the ceiling.
 */
/**
 * Sums `amount_usd`, not `amount`. Native units are not comparable across assets:
 * 100 XLM and 100 USDC are both "100" in their own column and two orders of
 * magnitude apart in dollars.
 */
export async function payoutTotalLast24h(db: Queryable, accountId: string): Promise<string> {
  const row = await db.one<{ total: string }>(
    `SELECT COALESCE(SUM(amount_usd), 0)::text AS total
       FROM account_ledger
      WHERE account_id = $1 AND kind = 'payout' AND created_at > now() - interval '24 hours'`,
    [accountId],
  )
  return row?.total ?? '0'
}

/** The hourly velocity limit counts payouts, so it needs a count and not a total. */
export async function payoutCountLastHour(db: Queryable, accountId: string): Promise<number> {
  const row = await db.one<{ count: string }>(
    `SELECT count(*)::text AS count
       FROM account_ledger
      WHERE account_id = $1 AND kind = 'payout' AND created_at > now() - interval '1 hour'`,
    [accountId],
  )
  return Number(row?.count ?? '0')
}

/** A wallet row scoped to an account, so a payout cannot name a stranger's wallet. */
export async function findAccountWallet(
  db: Queryable,
  accountId: string,
  walletId: string,
  network: Network,
): Promise<{ account_wallet_id: string; owner_address: string; fystack_wallet_id: string | null; status: string; address: string | null } | null> {
  return db.one(
    `SELECT aw.id AS account_wallet_id, w.owner_address, w.fystack_wallet_id, w.status, w.address
       FROM account_wallets aw
       JOIN wallets w ON w.id = aw.wallet_id
      WHERE aw.account_id = $1 AND aw.wallet_id = $2 AND w.network = $3`,
    [accountId, walletId, network],
  )
}
