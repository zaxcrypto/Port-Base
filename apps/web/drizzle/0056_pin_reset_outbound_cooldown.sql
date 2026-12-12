ALTER TABLE "approval_passwords" ADD COLUMN IF NOT EXISTS "outbound_cooldown_until" timestamp with time zone;
