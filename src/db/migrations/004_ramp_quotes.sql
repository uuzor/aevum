-- A quote is the price the user agreed to, and the only record of the fiat side
-- of an order: the vendor's placeOrder response carries settlement only. Storing
-- it also lets the order route prove the quote belongs to the caller instead of
-- trusting a quote id from the request body.
CREATE TABLE ramp_quotes (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_address        TEXT NOT NULL REFERENCES profiles(address) ON DELETE CASCADE,
  quote_id             TEXT NOT NULL UNIQUE,
  fiat_amount          NUMERIC(20, 2) NOT NULL,
  fiat_currency        TEXT NOT NULL,
  settlement_amount    NUMERIC(38, 18) NOT NULL,
  settlement_currency  TEXT NOT NULL,
  exchange_rate        TEXT NOT NULL,
  expires_at           TIMESTAMPTZ NOT NULL,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ramp_quotes_owner_idx ON ramp_quotes (owner_address);
