-- Gaian links several wallets to one user, and the first one stays primary for
-- good: the SDK says so and no endpoint changes it. A second address can
-- therefore never become the payer, but it can still reach the same vendor
-- identity — so the vendor id stops being unique per row. One person, several
-- local accounts.
ALTER TABLE ramp_users DROP CONSTRAINT ramp_users_gaian_user_id_key;

-- A nonce is proof of control for one purpose. Without that binding, a signature
-- collected to sign in could be replayed to attach the signer's address to
-- someone else's ramp user, and the signer would have no idea they agreed to it.
ALTER TABLE auth_nonces ADD COLUMN purpose TEXT NOT NULL DEFAULT 'sign-in';
