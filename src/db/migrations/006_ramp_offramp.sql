-- Off-ramp: a quote can pay out to a bank account instead of a QR merchant.
-- Gaian routes both directions through the same order endpoints, so direction
-- and the payout destination live on the quote and are copied onto the order it
-- becomes. The order row keeps its own copy because it is the record of where a
-- payment went; re-reading the quote later would let a changed quote rewrite
-- history.

ALTER TABLE ramp_quotes
  ADD COLUMN direction              TEXT NOT NULL DEFAULT 'on'
    CHECK (direction IN ('on', 'off')),
  ADD COLUMN payout_country         TEXT,
  ADD COLUMN payout_bank_code       TEXT,
  ADD COLUMN payout_account_number  TEXT,
  ADD COLUMN payout_beneficiary_name TEXT;

-- An off-ramp quote without a destination is unpayable, so the database refuses
-- one rather than leaving a row that can only fail later.
ALTER TABLE ramp_quotes
  ADD CONSTRAINT ramp_quotes_payout_complete CHECK (
    direction = 'on'
    OR (payout_country IS NOT NULL
        AND payout_bank_code IS NOT NULL
        AND payout_account_number IS NOT NULL)
  );

ALTER TABLE ramp_orders
  ADD COLUMN direction              TEXT NOT NULL DEFAULT 'on'
    CHECK (direction IN ('on', 'off')),
  ADD COLUMN payout_country         TEXT,
  ADD COLUMN payout_bank_code       TEXT,
  ADD COLUMN payout_account_number  TEXT,
  ADD COLUMN payout_beneficiary_name TEXT;

ALTER TABLE ramp_orders
  ADD CONSTRAINT ramp_orders_payout_complete CHECK (
    direction = 'on'
    OR (payout_country IS NOT NULL
        AND payout_bank_code IS NOT NULL
        AND payout_account_number IS NOT NULL)
  );
