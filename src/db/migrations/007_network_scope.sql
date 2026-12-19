-- One Stellar address exists on both chains, so every row that belongs to a
-- chain has to say which one. Rows written before this migration are testnet:
-- that is the only network this service has ever talked to, so the default is
-- the truth rather than a guess.

ALTER TABLE auth_nonces ADD COLUMN network TEXT NOT NULL DEFAULT 'testnet'
  CHECK (network IN ('testnet', 'mainnet'));
ALTER TABLE sessions    ADD COLUMN network TEXT NOT NULL DEFAULT 'testnet'
  CHECK (network IN ('testnet', 'mainnet'));
ALTER TABLE wallets     ADD COLUMN network TEXT NOT NULL DEFAULT 'testnet'
  CHECK (network IN ('testnet', 'mainnet'));
ALTER TABLE withdrawals ADD COLUMN network TEXT NOT NULL DEFAULT 'testnet'
  CHECK (network IN ('testnet', 'mainnet'));
ALTER TABLE ramp_users  ADD COLUMN network TEXT NOT NULL DEFAULT 'testnet'
  CHECK (network IN ('testnet', 'mainnet'));
ALTER TABLE ramp_quotes ADD COLUMN network TEXT NOT NULL DEFAULT 'testnet'
  CHECK (network IN ('testnet', 'mainnet'));
ALTER TABLE ramp_orders ADD COLUMN network TEXT NOT NULL DEFAULT 'testnet'
  CHECK (network IN ('testnet', 'mainnet'));

-- Uniqueness has to widen with the network. A reference id, a quote id or a
-- deposit address that is unique per network is still one wallet per network,
-- and without this the second network's insert would collide with the first's.

ALTER TABLE wallets DROP CONSTRAINT wallets_chain_address_key;
ALTER TABLE wallets ADD CONSTRAINT wallets_network_chain_address_key
  UNIQUE (network, chain, address);
ALTER TABLE wallets DROP CONSTRAINT wallets_owner_reference_key;
ALTER TABLE wallets ADD CONSTRAINT wallets_owner_network_reference_key
  UNIQUE (owner_address, network, reference_id);

ALTER TABLE withdrawals DROP CONSTRAINT withdrawals_owner_reference_key;
ALTER TABLE withdrawals ADD CONSTRAINT withdrawals_owner_network_reference_key
  UNIQUE (owner_address, network, reference_id);

ALTER TABLE ramp_users DROP CONSTRAINT ramp_users_owner_address_key;
ALTER TABLE ramp_users ADD CONSTRAINT ramp_users_owner_network_key
  UNIQUE (owner_address, network);

ALTER TABLE ramp_quotes DROP CONSTRAINT ramp_quotes_quote_id_key;
ALTER TABLE ramp_quotes ADD CONSTRAINT ramp_quotes_network_quote_id_key
  UNIQUE (network, quote_id);

ALTER TABLE ramp_orders DROP CONSTRAINT ramp_orders_owner_reference_key;
ALTER TABLE ramp_orders ADD CONSTRAINT ramp_orders_owner_network_reference_key
  UNIQUE (owner_address, network, reference_id);

-- Listing is always "this owner on this network, newest first", so the network
-- belongs in the index that serves it.
DROP INDEX wallets_owner_idx;
CREATE INDEX wallets_owner_idx ON wallets (owner_address, network, created_at DESC);

DROP INDEX withdrawals_owner_idx;
CREATE INDEX withdrawals_owner_idx ON withdrawals (owner_address, network, created_at DESC);

DROP INDEX ramp_orders_owner_idx;
CREATE INDEX ramp_orders_owner_idx ON ramp_orders (owner_address, network, created_at DESC);

DROP INDEX ramp_quotes_owner_idx;
CREATE INDEX ramp_quotes_owner_idx ON ramp_quotes (owner_address, network);
