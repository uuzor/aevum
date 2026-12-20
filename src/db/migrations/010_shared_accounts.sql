-- A shared account is our object, not Fystack's: the vendor has no concept of a
-- household or a team, only wallets and policies. So the account, its members,
-- its limits and its ledger live here, and each child account maps to exactly
-- one vendor wallet.
--
-- Two layers of control, deliberately:
--   account_limits  - what our app allows (product rules, changeable in-app)
--   wallet_ceilings - what the vendor enforces (the hard ceiling, approval-gated)
-- The ceiling must sit at or above the limit. A bug in our layer can then only
-- spend up to the ceiling, and the ceiling cannot be raised by the credential
-- that spends.
CREATE TABLE accounts (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_address TEXT NOT NULL REFERENCES profiles(address) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  kind          TEXT NOT NULL DEFAULT 'household',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT accounts_kind_check CHECK (kind IN ('household', 'team')),
  CONSTRAINT accounts_name_length CHECK (char_length(name) BETWEEN 1 AND 64)
);

CREATE INDEX accounts_owner_idx ON accounts (owner_address, created_at DESC);

-- One row per person who can act on the account. The owner is also a member, so
-- a permission check never has to special-case the owner address.
CREATE TABLE account_members (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id     UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  member_address TEXT NOT NULL,
  role           TEXT NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT account_members_role_check CHECK (role IN ('owner', 'approver', 'spender', 'viewer')),
  CONSTRAINT account_members_unique UNIQUE (account_id, member_address)
);

CREATE INDEX account_members_account_idx ON account_members (account_id, created_at);
CREATE INDEX account_members_address_idx ON account_members (member_address);

-- Exactly one owner per account: a second owner would make "who may close this"
-- ambiguous, and there is no transfer flow yet.
CREATE UNIQUE INDEX account_members_one_owner
  ON account_members (account_id)
  WHERE role = 'owner';

-- The product limit, one per account so every child inherits it. Kept separate
-- from wallet_ceilings because this is ours to change without an approval.
CREATE TABLE account_limits (
  account_id          UUID PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  per_transaction_usd NUMERIC(20, 2) NOT NULL,
  daily_usd           NUMERIC(20, 2) NOT NULL,
  hourly_count        INTEGER NOT NULL,
  assets              JSONB NOT NULL,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT account_limits_positive
    CHECK (per_transaction_usd > 0 AND daily_usd > 0 AND hourly_count > 0),
  CONSTRAINT account_limits_ordering CHECK (per_transaction_usd <= daily_usd)
);

-- The child accounts. One vendor wallet each, never one per member: the vendor
-- keys its limit machinery off the wallet, so a wallet per child is exactly the
-- granularity a per-child cap needs.
CREATE TABLE account_wallets (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  wallet_id  UUID NOT NULL REFERENCES wallets(id) ON DELETE CASCADE,
  label      TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- A wallet belongs to one account. Sharing one wallet between accounts would
  -- make its ceiling answer to two different limit sets.
  CONSTRAINT account_wallets_unique_wallet UNIQUE (wallet_id)
);

CREATE INDEX account_wallets_account_idx ON account_wallets (account_id, created_at);

-- Our book of record. The vendor shows money movement; this shows the decision:
-- who asked, under which limit, and what the app allowed. Every row carries a
-- reference so it can be reconciled against the vendor's transaction list.
CREATE TABLE account_ledger (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  wallet_id  UUID REFERENCES wallets(id) ON DELETE SET NULL,
  kind       TEXT NOT NULL,
  amount     NUMERIC(38, 7) NOT NULL,
  asset      TEXT NOT NULL,
  -- Vendor withdrawal id, Stellar tx hash, or our own reference.
  reference  TEXT,
  actor      TEXT,
  memo       TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT account_ledger_kind_check
    CHECK (kind IN ('top_up', 'payout', 'reserve', 'fee')),
  CONSTRAINT account_ledger_positive CHECK (amount > 0)
);

CREATE INDEX account_ledger_account_idx ON account_ledger (account_id, created_at DESC);
CREATE INDEX account_ledger_spend_idx ON account_ledger (account_id, created_at DESC)
  WHERE kind = 'payout';
