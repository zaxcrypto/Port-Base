ALTER TABLE "user_mfa_settings"
  ADD COLUMN IF NOT EXISTS "require_internal_2fa" boolean DEFAULT false NOT NULL;
