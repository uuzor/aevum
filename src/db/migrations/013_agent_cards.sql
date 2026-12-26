-- An agent card is a smart account on Stellar, and its agents are context rules.
--
-- The card is a contract account the user creates with a passkey and funds from
-- their own wallet. Each agent is an Ed25519 key allowed to call one asset's
-- `transfer` on that account, under a `spending_limit` policy installed on the
-- same rule. The limit lives in the contract, so it holds even if this service,
-- its database, or the agent's operator decide otherwise: the only party that
-- can move the money is the account, and the account asks the policy first.
--
-- Nothing here is a spend key. `card_agents.sealed_secret` exists so the app can
-- run an agent on the user's behalf for the demo; it is bounded by the on-chain
-- limit, which is why it is acceptable to hold at all.
CREATE TABLE agent_cards (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id         UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  -- The human who issued it, for the list and for the reclaim.
  owner_address      TEXT NOT NULL,
  label              TEXT NOT NULL,
  -- C…: the contract account. Null until the browser has deployed it.
  smart_account      TEXT UNIQUE,
  -- The passkey that owns the account. Kept so the UI can say which device.
  credential_id      TEXT,
  account_wasm_hash  TEXT,
  asset_code         TEXT NOT NULL,
  asset_issuer       TEXT,
  -- C…: the Stellar Asset Contract the card spends through.
  asset_contract     TEXT NOT NULL,
  state              TEXT NOT NULL DEFAULT 'pending',
  last_error         TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT agent_cards_state_check
    CHECK (state IN ('pending', 'active', 'frozen', 'revoked'))
);

CREATE INDEX agent_cards_account_idx ON agent_cards (account_id, created_at DESC);

CREATE TABLE card_agents (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  card_id         UUID NOT NULL REFERENCES agent_cards(id) ON DELETE CASCADE,
  label           TEXT NOT NULL,
  -- The agent's own key: a G address and the 32-byte Ed25519 key behind it.
  address         TEXT NOT NULL,
  public_key      TEXT NOT NULL,
  -- sha256 of the secret. The agent authenticates with the secret itself; this
  -- is the lookup, so the plaintext never has to be compared.
  key_hash        TEXT NOT NULL UNIQUE,
  sealed_secret   TEXT,
  -- The context rule on the smart account that authorises this agent.
  rule_id         INTEGER,
  -- The on-chain spending limit and its period, mirrored for display only.
  limit_amount    NUMERIC(20, 7) NOT NULL,
  period_ledgers  INTEGER NOT NULL,
  policy_address  TEXT NOT NULL,
  state           TEXT NOT NULL DEFAULT 'pending',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT card_agents_state_check
    CHECK (state IN ('pending', 'active', 'revoked')),
  CONSTRAINT card_agents_limit_positive CHECK (limit_amount > 0),
  CONSTRAINT card_agents_rule_once UNIQUE (card_id, rule_id)
);

CREATE INDEX card_agents_card_idx ON card_agents (card_id, created_at DESC);

-- Every attempt lands here, refusals included: a card product is partly an
-- audit trail, and "the policy said no at 14:02" is the answer to "why did the
-- agent stop working".
CREATE TABLE card_charges (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  card_id         UUID NOT NULL REFERENCES agent_cards(id) ON DELETE CASCADE,
  agent_id        UUID NOT NULL REFERENCES card_agents(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  amount          NUMERIC(20, 7) NOT NULL,
  destination     TEXT NOT NULL,
  memo            TEXT,
  tx_hash         TEXT,
  state           TEXT NOT NULL,
  refusal_code    TEXT,
  note            TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT card_charges_state_check
    CHECK (state IN ('pending', 'settled', 'failed', 'refused')),
  CONSTRAINT card_charges_once UNIQUE (card_id, idempotency_key)
);

CREATE INDEX card_charges_card_idx ON card_charges (card_id, created_at DESC);
CREATE INDEX card_charges_agent_idx ON card_charges (agent_id, created_at DESC);
