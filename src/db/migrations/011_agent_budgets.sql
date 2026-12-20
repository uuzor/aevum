-- A payout limit is a USD limit, and a payout is denominated in an asset, so the
-- ledger has to carry both: the amount that moved, and what it was worth when we
-- allowed it. Deriving USD at read time would silently re-price history.
ALTER TABLE account_ledger ADD COLUMN amount_usd NUMERIC(20, 2);

-- An agent is a key, not a person: it cannot hold a role, cannot sign in, and
-- cannot be a member. It gets its own table so a budget can be attached to the
-- key id the vendor sees on the request.
--
-- The key itself is minted in the Fystack dashboard (wallet-scoped keys have no
-- API), so this table records an existing key id and the budget around it. That
-- is also why `fystack_key_id` is unique: one budget per key, or two rules would
-- fight over the same principal.
CREATE TABLE agent_keys (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  fystack_key_id TEXT NOT NULL,
  label         TEXT NOT NULL,
  -- The wallet the agent may spend from. Null means "any wallet on the account",
  -- which is wider than it sounds: the policy still caps the key's total outflow.
  wallet_id     UUID REFERENCES wallets(id) ON DELETE SET NULL,
  per_transaction_usd NUMERIC(20, 2) NOT NULL,
  daily_usd           NUMERIC(20, 2) NOT NULL,
  assets        JSONB NOT NULL,
  policy_id     TEXT,
  policy_name   TEXT NOT NULL,
  state         TEXT NOT NULL DEFAULT 'requested',
  last_error    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT agent_keys_state_check
    CHECK (state IN ('requested', 'pending_approval', 'active', 'failed')),
  CONSTRAINT agent_keys_unique_key UNIQUE (account_id, fystack_key_id),
  CONSTRAINT agent_keys_positive CHECK (per_transaction_usd > 0 AND daily_usd > 0),
  CONSTRAINT agent_keys_ordering CHECK (per_transaction_usd <= daily_usd)
);

CREATE INDEX agent_keys_account_idx ON agent_keys (account_id, created_at DESC);
