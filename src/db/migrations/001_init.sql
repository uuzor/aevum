-- Aether Rails schema, v1.
--
-- Two conventions run through this file:
--
-- 1. Every resource-creating table carries (owner_address, reference_id,
--    request_hash). The UNIQUE constraint is what makes idempotency real under
--    concurrent retries — an application-level "check then insert" races. The
--    hash is what separates a safe replay from the same key used with a
--    different body, which must fail with IDEMPOTENCY_KEY_REUSED.
--
-- 2. Status columns that mirror a vendor state machine (withdrawals,
--    ramp_orders, ramp_users.kyc_status) deliberately carry no CHECK
--    constraint. If Fystack or Gaian adds a state, a CHECK would make the
--    insert fail and we would lose the record of a real, already-moving
--    withdrawal. Columns that encode our own vocabulary (kind, wallet_type,
--    provider, wallets.status) are constrained.

CREATE TABLE profiles (
  address     TEXT PRIMARY KEY,
  username    TEXT UNIQUE,
  avatar_url  TEXT,
  kind        TEXT NOT NULL DEFAULT 'human' CHECK (kind IN ('human', 'agent')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT profiles_username_format
    CHECK (username IS NULL OR username ~ '^[a-z0-9_]{3,20}$')
);

CREATE TABLE wallets (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_address     TEXT NOT NULL REFERENCES profiles(address) ON DELETE CASCADE,
  fystack_wallet_id UUID NOT NULL UNIQUE,
  address           TEXT NOT NULL,
  chain             TEXT NOT NULL DEFAULT 'stellar',
  label             TEXT,
  wallet_type       TEXT NOT NULL DEFAULT 'mpc' CHECK (wallet_type IN ('mpc', 'hd_mpc', 'standard')),
  status            TEXT NOT NULL CHECK (status IN ('pending', 'ready', 'failed')),
  reference_id      TEXT NOT NULL,
  request_hash      TEXT NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT wallets_owner_reference_key UNIQUE (owner_address, reference_id),
  CONSTRAINT wallets_chain_address_key   UNIQUE (chain, address)
);

CREATE INDEX wallets_owner_idx ON wallets (owner_address, created_at DESC);

CREATE TABLE ramp_users (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_address   TEXT NOT NULL UNIQUE REFERENCES profiles(address) ON DELETE CASCADE,
  gaian_user_id   TEXT NOT NULL UNIQUE,
  kyc_status      TEXT NOT NULL DEFAULT 'NOT_STARTED',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE ramp_orders (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_address        TEXT NOT NULL REFERENCES profiles(address) ON DELETE CASCADE,
  gaian_order_id       TEXT NOT NULL UNIQUE,
  quote_id             TEXT NOT NULL,
  status               TEXT NOT NULL,
  status_label         TEXT,
  fiat_amount          NUMERIC(20, 2) NOT NULL,
  fiat_currency        TEXT NOT NULL,
  settlement_amount    NUMERIC(38, 18) NOT NULL,
  settlement_currency  TEXT NOT NULL,
  deposit_address      TEXT NOT NULL,
  memo                 TEXT,
  encoded_transaction  TEXT,
  expires_at           TIMESTAMPTZ,
  tx_hash              TEXT,
  reference_id         TEXT NOT NULL,
  request_hash         TEXT NOT NULL,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ramp_orders_owner_reference_key UNIQUE (owner_address, reference_id)
);

CREATE INDEX ramp_orders_owner_idx ON ramp_orders (owner_address, created_at DESC);

CREATE TABLE withdrawals (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_address      TEXT NOT NULL REFERENCES profiles(address) ON DELETE CASCADE,
  wallet_id          UUID NOT NULL REFERENCES wallets(id) ON DELETE RESTRICT,
  fystack_id         TEXT NOT NULL UNIQUE,
  status             TEXT NOT NULL,
  amount             NUMERIC(38, 18) NOT NULL,
  asset_id           TEXT NOT NULL,
  asset_symbol       TEXT,
  recipient_address  TEXT NOT NULL,
  auto_approved      BOOLEAN NOT NULL DEFAULT false,
  policy_bypassed    BOOLEAN NOT NULL DEFAULT false,
  tx_hash            TEXT,
  error_reason       TEXT,
  reference_id       TEXT NOT NULL,
  request_hash       TEXT NOT NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT withdrawals_owner_reference_key UNIQUE (owner_address, reference_id),
  CONSTRAINT withdrawals_amount_positive CHECK (amount > 0)
);

CREATE INDEX withdrawals_owner_idx ON withdrawals (owner_address, created_at DESC);

-- Drives the reconciliation poller: only in-flight rows are worth re-reading.
CREATE INDEX withdrawals_inflight_idx ON withdrawals (status)
  WHERE status IN ('PENDING_APPROVAL', 'APPROVED', 'EXECUTED');

CREATE TABLE sessions (
  id          UUID PRIMARY KEY,
  address     TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at  TIMESTAMPTZ NOT NULL,
  revoked_at  TIMESTAMPTZ
);

CREATE INDEX sessions_address_idx ON sessions (address) WHERE revoked_at IS NULL;
CREATE INDEX sessions_expiry_idx ON sessions (expires_at);

CREATE TABLE auth_nonces (
  address     TEXT NOT NULL,
  nonce       TEXT NOT NULL,
  expires_at  TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (address, nonce)
);

CREATE INDEX auth_nonces_expiry_idx ON auth_nonces (expires_at);

-- Vendor webhooks are at-least-once, so every delivery is recorded and the
-- UNIQUE pair is what makes replay harmless. `processed_at` lets the handler
-- be idempotent and lets a failed handler be retried.
CREATE TABLE provider_events (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider      TEXT NOT NULL CHECK (provider IN ('fystack', 'gaian')),
  event_id      TEXT NOT NULL,
  event_type    TEXT NOT NULL,
  payload       JSONB NOT NULL,
  received_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at  TIMESTAMPTZ,
  CONSTRAINT provider_events_provider_event_key UNIQUE (provider, event_id)
);

CREATE INDEX provider_events_unprocessed_idx ON provider_events (received_at)
  WHERE processed_at IS NULL;

CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER profiles_set_updated_at     BEFORE UPDATE ON profiles     FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER wallets_set_updated_at      BEFORE UPDATE ON wallets      FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER ramp_users_set_updated_at   BEFORE UPDATE ON ramp_users   FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER ramp_orders_set_updated_at  BEFORE UPDATE ON ramp_orders  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER withdrawals_set_updated_at  BEFORE UPDATE ON withdrawals  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
