ALTER TABLE "sessions"
  ADD COLUMN IF NOT EXISTS "two_step_verified" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "user_two_step" (
  "user_id" text PRIMARY KEY NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "enabled" boolean DEFAULT false NOT NULL,
  "password_hash" text,
  "password_hint" text,
  "telegram_user_id" text,
  "telegram_username" text,
  "recovery_code_hash" text,
  "failed_attempts" integer DEFAULT 0 NOT NULL,
  "locked_until" timestamp with time zone,
  "enabled_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "telegram_2sv_setup_tokens" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "token_hash" text NOT NULL UNIQUE,
  "user_id" text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "purpose" text DEFAULT 'setup' NOT NULL,
  "password_hash" text,
  "password_hint" text,
  "telegram_user_id" text,
  "telegram_username" text,
  "expires_at" timestamp with time zone NOT NULL,
  "consumed_at" timestamp with time zone,
  "completed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "telegram_2sv_setup_tokens_user_id" ON "telegram_2sv_setup_tokens" USING btree ("user_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "telegram_2sv_otps" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "telegram_user_id" text NOT NULL,
  "purpose" text NOT NULL,
  "otp_hash" text NOT NULL,
  "setup_token_id" uuid REFERENCES "telegram_2sv_setup_tokens"("id") ON DELETE CASCADE,
  "attempts" integer DEFAULT 0 NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "consumed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "telegram_2sv_otps_user_purpose" ON "telegram_2sv_otps" USING btree ("user_id", "purpose");
