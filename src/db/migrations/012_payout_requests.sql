-- Family-style approval: a payout above a soft limit becomes a request the owner
-- can approve, instead of a flat refusal. The ceiling is untouched by this: an
-- approval raises our dial, never the vendor's wall.

CREATE TABLE IF NOT EXISTS payout_requests (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id         UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  wallet_id          UUID NOT NULL REFERENCES wallets(id) ON DELETE CASCADE,
  requested_by       TEXT NOT NULL,
  asset_id           TEXT NOT NULL,
  asset_symbol       TEXT NOT NULL,
  amount             NUMERIC(38, 7) NOT NULL,
  -- The figure the limits were judged against, frozen at request time. Rates
  -- move, and a request must not become approvable because XLM dipped.
  amount_usd         NUMERIC(20, 2) NOT NULL,
  recipient_address  TEXT NOT NULL,
  memo               TEXT,
  network            TEXT NOT NULL,
  idempotency_key    TEXT NOT NULL,
  state              TEXT NOT NULL DEFAULT 'pending',
  -- One for a household: the owner decides. A team treasury raises this later.
  required_approvals INTEGER NOT NULL DEFAULT 1,
  decided_by         TEXT,
  decided_at         TIMESTAMPTZ,
  -- Why it was refused, denied or failed. Null while pending.
  reason             TEXT,
  withdrawal_id      UUID,
  -- A request is a promise about today's prices and today's limits, so it does
  -- not live forever.
  expires_at         TIMESTAMPTZ NOT NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT payout_requests_state_check
    CHECK (state IN ('pending', 'approved', 'denied', 'expired', 'executed', 'failed')),
  CONSTRAINT payout_requests_positive CHECK (amount > 0 AND amount_usd > 0),
  CONSTRAINT payout_requests_required CHECK (required_approvals > 0),
  -- One request per key, so a double submit cannot open two approvals.
  CONSTRAINT payout_requests_idempotency UNIQUE (account_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS payout_requests_queue_idx
  ON payout_requests (account_id, state, created_at DESC);

CREATE INDEX IF NOT EXISTS payout_requests_expiry_idx
  ON payout_requests (expires_at) WHERE state = 'pending';

-- One row per person who said yes. A household needs one; a 2-of-3 needs two,
-- and the difference is a number on the request, not a different table.
CREATE TABLE IF NOT EXISTS payout_request_approvals (
  request_id UUID NOT NULL REFERENCES payout_requests(id) ON DELETE CASCADE,
  approver   TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (request_id, approver)
);
