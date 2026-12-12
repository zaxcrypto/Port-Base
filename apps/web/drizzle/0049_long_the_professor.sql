CREATE TABLE "settings_audit" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"changes" jsonb NOT NULL,
	"approved" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "settings" DROP CONSTRAINT "settings_telegram_per_tx_non_negative";--> statement-breakpoint
ALTER TABLE "settings" ALTER COLUMN "telegram_per_tx_limit_units" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "settings" ALTER COLUMN "telegram_per_tx_limit_units" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "social_pay_limit_units" numeric(78, 0) DEFAULT 20000000 NOT NULL;--> statement-breakpoint
ALTER TABLE "settings_audit" ADD CONSTRAINT "settings_audit_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "settings_audit_user_created" ON "settings_audit" USING btree ("user_id","created_at");--> statement-breakpoint
ALTER TABLE "settings" ADD CONSTRAINT "settings_social_pay_limit_non_negative" CHECK ("settings"."social_pay_limit_units" >= 0);--> statement-breakpoint
ALTER TABLE "settings" ADD CONSTRAINT "settings_telegram_per_tx_non_negative" CHECK ("settings"."telegram_per_tx_limit_units" is null or "settings"."telegram_per_tx_limit_units" >= 0);--> statement-breakpoint
-- Backfill: never raise an existing user's effective social cap. X replies without a custom limit
-- were capped at passkeyThreshold, so the global default per user is min(20 USDC, passkeyThreshold,
-- dailyLimit). Existing telegram_per_tx_limit_units values stay as explicit channel overrides.
UPDATE "settings" SET "social_pay_limit_units" = LEAST(20000000, "passkey_threshold_units", "daily_limit_units");