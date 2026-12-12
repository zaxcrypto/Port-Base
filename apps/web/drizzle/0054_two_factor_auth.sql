ALTER TABLE "sessions"
  ADD COLUMN IF NOT EXISTS "mfa_verified" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "user_mfa_settings" (
  "user_id" text PRIMARY KEY NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "enabled" boolean DEFAULT false NOT NULL,
  "totp_secret_enc" text,
  "totp_verified_at" timestamp with time zone,
  "last_totp_step" bigint,
  "security_password_hash" text,
  "security_password_set_at" timestamp with time zone,
  "preferred_method" text DEFAULT 'passkey' NOT NULL,
  "failed_attempts" integer DEFAULT 0 NOT NULL,
  "locked_until" timestamp with time zone,
  "enabled_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "user_mfa_recovery_codes" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "code_salt" text NOT NULL,
  "code_hash" text NOT NULL,
  "used_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_mfa_recovery_codes_user_id" ON "user_mfa_recovery_codes" USING btree ("user_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "mfa_step_up_tokens" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "token_hash" text NOT NULL UNIQUE,
  "action_scope" text NOT NULL,
  "method" text NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "consumed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mfa_step_up_tokens_user_scope" ON "mfa_step_up_tokens" USING btree ("user_id", "action_scope");
