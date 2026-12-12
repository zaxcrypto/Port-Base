-- A 2SV reset must freeze outbound transfers for 24h even for people who never set a Payment PIN:
-- the cooldown lives on approval_passwords, so the row has to exist without a secret. A NULL hash
-- means exactly that — no password/PIN is set — and every read treats it as "not set".
ALTER TABLE "approval_passwords" ALTER COLUMN "hash" DROP NOT NULL;
