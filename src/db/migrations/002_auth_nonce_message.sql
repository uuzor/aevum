-- The signed text is issued by us and stored verbatim.
--
-- Reconstructing it at verification time from (domain, address, nonce, expiry)
-- would mean the exact bytes depend on formatting on both sides. Storing the
-- message makes verification a byte comparison against what the client was
-- actually told to sign, and keeps outstanding nonces valid if the message
-- format ever changes.
ALTER TABLE auth_nonces ADD COLUMN message TEXT NOT NULL;
