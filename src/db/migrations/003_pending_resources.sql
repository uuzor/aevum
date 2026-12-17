-- A resource is recorded the moment we accept it, which is before the provider
-- has confirmed it. At that instant the provider id and the on-chain address do
-- not exist yet. Nullable says that honestly; a placeholder would be
-- indistinguishable from a real id and could be sent to Fystack by mistake.
ALTER TABLE wallets     ALTER COLUMN fystack_wallet_id DROP NOT NULL;
ALTER TABLE wallets     ALTER COLUMN address            DROP NOT NULL;
ALTER TABLE withdrawals ALTER COLUMN fystack_id         DROP NOT NULL;
