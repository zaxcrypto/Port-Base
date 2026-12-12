CREATE TABLE "telegram_bot_sessions" (
	"telegram_user_id" text PRIMARY KEY NOT NULL,
	"state" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "telegram_pending_approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"chat_id" text NOT NULL,
	"message_id" text NOT NULL,
	"recipient_telegram_id" text NOT NULL,
	"recipient_username" text,
	"amount_units" numeric(78, 0) NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"payment_id" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "telegram_pending_approvals_amount_positive" CHECK ("telegram_pending_approvals"."amount_units" > 0),
	CONSTRAINT "telegram_pending_approvals_status_known" CHECK ("telegram_pending_approvals"."status" in ('pending', 'approved', 'cancelled', 'expired'))
);
--> statement-breakpoint
CREATE TABLE "telegram_webhook_updates" (
	"update_id" bigint PRIMARY KEY NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "telegram_bot_from" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "telegram_per_tx_limit_units" numeric(78, 0) DEFAULT 25000000 NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "telegram_daily_limit_units" numeric(78, 0) DEFAULT 100000000 NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "telegram_require_web_approval_above_units" numeric(78, 0) DEFAULT 50000000 NOT NULL;--> statement-breakpoint
ALTER TABLE "telegram_pending_approvals" ADD CONSTRAINT "telegram_pending_approvals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "telegram_pending_approvals" ADD CONSTRAINT "telegram_pending_approvals_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "telegram_bot_sessions_expires" ON "telegram_bot_sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "telegram_pending_approvals_user_status" ON "telegram_pending_approvals" USING btree ("user_id","status");--> statement-breakpoint
ALTER TABLE "settings" ADD CONSTRAINT "settings_telegram_per_tx_non_negative" CHECK ("settings"."telegram_per_tx_limit_units" >= 0);--> statement-breakpoint
ALTER TABLE "settings" ADD CONSTRAINT "settings_telegram_daily_non_negative" CHECK ("settings"."telegram_daily_limit_units" >= 0);--> statement-breakpoint
ALTER TABLE "settings" ADD CONSTRAINT "settings_telegram_web_approval_non_negative" CHECK ("settings"."telegram_require_web_approval_above_units" >= 0);