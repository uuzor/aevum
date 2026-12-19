-- A bank account a payout can be sent to, saved once so a merchant can be paid
-- out with one tap instead of retyping a national account number every time.
-- The full number is stored because a quote needs it; the API returns only a
-- masked form on the list route so it never round-trips through a browser.
CREATE TABLE payout_accounts (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_address     TEXT NOT NULL REFERENCES profiles(address) ON DELETE CASCADE,
  country           TEXT NOT NULL,
  bank_code         TEXT NOT NULL,
  account_number    TEXT NOT NULL,
  beneficiary_name  TEXT,
  is_default        BOOLEAN NOT NULL DEFAULT false,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT payout_accounts_owner_account_key
    UNIQUE (owner_address, country, bank_code, account_number),
  CONSTRAINT payout_accounts_country_format CHECK (country ~ '^[A-Z]{2}$'),
  CONSTRAINT payout_accounts_account_number_format CHECK (account_number ~ '^[0-9]{4,34}$')
);

-- One default per owner: the payout form has a single "send to my bank" tap,
-- and two defaults would make that ambiguous.
CREATE UNIQUE INDEX payout_accounts_one_default
  ON payout_accounts (owner_address)
  WHERE is_default;

CREATE INDEX payout_accounts_owner_idx ON payout_accounts (owner_address, created_at DESC);
