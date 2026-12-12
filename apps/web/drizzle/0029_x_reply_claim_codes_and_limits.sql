CREATE TABLE "x_claim_mentions" (
	"post_id" text PRIMARY KEY NOT NULL,
	"author_account_id" text NOT NULL,
	"author_handle" text NOT NULL,
	"author_created_at" timestamp with time zone,
	"destination" text NOT NULL,
	"claim_code" text,
	"token" text DEFAULT 'USDC' NOT NULL,
	"conversation_id" text NOT NULL,
	"posted_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"reason" text,
	"claimed_count" integer DEFAULT 0 NOT NULL,
	"claimed_total_units" numeric(78, 0) DEFAULT 0 NOT NULL,
	"reply_post_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "x_claim_mentions_status_known" CHECK ("x_claim_mentions"."status" in ('pending', 'claimed', 'refused', 'ignored')),
	CONSTRAINT "x_claim_mentions_destination_format" CHECK (destination ~ '^0x[0-9a-f]{40}$'),
	CONSTRAINT "x_claim_mentions_claim_code_format" CHECK (claim_code is null or claim_code ~ '^[0-9]{7,8}$'),
	CONSTRAINT "x_claim_mentions_id_formats" CHECK (post_id ~ '^[0-9]{1,19}$' and author_account_id ~ '^[0-9]{1,19}$' and conversation_id ~ '^[0-9]{1,19}$' and (reply_post_id is null or reply_post_id ~ '^[0-9]{1,19}$'))
);
--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_direct_shape";--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "claim_code" text;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "x_reply_limit_units" numeric(78, 0);--> statement-breakpoint
CREATE INDEX "x_claim_mentions_pending" ON "x_claim_mentions" USING btree ("created_at") WHERE "x_claim_mentions"."status" = 'pending';--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_claim_code_unique" UNIQUE("claim_code");--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_claim_code_format" CHECK (claim_code is null or claim_code ~ '^[0-9]{7,8}$');--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_direct_shape" CHECK ("payments"."route" <> 'direct' or (
        "payments"."status" in ('pending', 'completed', 'failed')
        and "payments"."recipient_user_id" is not null
        and "payments"."escrow_salt" is null and "payments"."escrow_recipient_key" is null and "payments"."escrow_deposit_id" is null
        and "payments"."expires_at" is null and "payments"."claim_token_hash" is null and "payments"."claimed_to" is null
        and "payments"."refund_days" is null and not "payments"."reply_claim" and "payments"."claim_code" is null and "payments"."escrow_address" is null
        and "payments"."claim_password_hash" is null and not "payments"."is_private"
        and "payments"."claim_chain" is null and "payments"."claim_external_address" is null and "payments"."claim_bridge_tx_hash" is null
      ));--> statement-breakpoint
ALTER TABLE "settings" ADD CONSTRAINT "settings_x_reply_limit_non_negative" CHECK ("settings"."x_reply_limit_units" is null or "settings"."x_reply_limit_units" >= 0);