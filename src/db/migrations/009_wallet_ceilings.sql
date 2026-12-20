-- Every wallet Fystack provisions is governed by a policy ceiling, and the
-- ceiling is the only thing standing between a compromised API key and the
-- whole balance. It lives in its own table because it has a lifecycle the
-- wallet does not: a policy write is approval-gated at the vendor, so a wallet
-- can be `ready` while its ceiling is still waiting for a human.
--
-- `state` is deliberately not derived from the wallet:
--   requested        - we asked the vendor, nothing is enforced yet
--   pending_approval - the vendor accepted the request and queued it
--   active           - the policy is active AND lists this wallet
--   failed           - the vendor rejected it; needs a human, not a retry
-- Only `active` may be reported as protected. Anything else is a gap.
CREATE TABLE wallet_ceilings (
  wallet_id          UUID PRIMARY KEY REFERENCES wallets(id) ON DELETE CASCADE,
  policy_id          TEXT,
  policy_name        TEXT NOT NULL,
  -- Vendor id of the approval request, so an operator can find the queue item.
  approval_request_id TEXT,
  state              TEXT NOT NULL DEFAULT 'requested',
  -- The spec the rules were built from, kept so a change is a diff and not a guess.
  per_transaction_usd NUMERIC(20, 2) NOT NULL,
  daily_usd           NUMERIC(20, 2) NOT NULL,
  hourly_count        INTEGER NOT NULL,
  assets              JSONB NOT NULL,
  -- Null unless we could name the key that is allowed to auto-approve; without
  -- it the policy is DENY-only and every withdrawal waits for a human.
  auto_approve_key_id TEXT,
  last_error          TEXT,
  last_checked_at     TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT wallet_ceilings_state_check
    CHECK (state IN ('requested', 'pending_approval', 'active', 'failed')),
  CONSTRAINT wallet_ceilings_positive_limits
    CHECK (per_transaction_usd > 0 AND daily_usd > 0 AND hourly_count > 0),
  -- A per-transaction cap above the daily cap is a configuration error that
  -- silently disables the daily limit, so refuse it at the boundary.
  CONSTRAINT wallet_ceilings_ordering
    CHECK (per_transaction_usd <= daily_usd)
);

CREATE INDEX wallet_ceilings_state_idx ON wallet_ceilings (state);
CREATE INDEX wallet_ceilings_policy_idx ON wallet_ceilings (policy_id);

-- The base reserve a Stellar account needs before it can hold anything, and
-- the trustline reserve on top of it, are paid by us. Recording both the amount
-- and the transaction keeps the float auditable: this is real XLM leaving the
-- payer, and it is recoverable when the account is merged.
ALTER TABLE wallets
  ADD COLUMN reserve_funded_at TIMESTAMPTZ,
  ADD COLUMN reserve_xlm NUMERIC(20, 7),
  ADD COLUMN funding_tx_hash TEXT;
