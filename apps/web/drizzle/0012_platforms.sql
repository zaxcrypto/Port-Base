-- Platforms (#84): a payment can go to a Farcaster account (its FID) as well as an X account, and a claim
-- session can prove either. Additive, so the version running during a deploy keeps working: existing rows
-- default to X, and the columns that hold the account ID keep their X names.
CREATE TABLE "farcaster_sign_ins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"cookie_hash" text NOT NULL,
	"nonce" text NOT NULL,
	"channel_token" text NOT NULL,
	"return_path" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	CONSTRAINT "farcaster_sign_ins_cookie_hash_unique" UNIQUE("cookie_hash"),
	CONSTRAINT "farcaster_sign_ins_cookie_hash_format" CHECK (cookie_hash ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "farcaster_sign_ins_nonce_format" CHECK (nonce ~ '^[A-Za-z0-9]{16,64}$'),
	CONSTRAINT "farcaster_sign_ins_return_path" CHECK (return_path ~ '^/claim(/[A-Za-z0-9_-]{43})?$')
);
--> statement-breakpoint
DROP INDEX "payments_held_by_x_user";--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "recipient_platform" text DEFAULT 'x' NOT NULL;--> statement-breakpoint
ALTER TABLE "x_claim_sessions" ADD COLUMN "platform" text DEFAULT 'x' NOT NULL;--> statement-breakpoint
CREATE INDEX "payments_held_by_account" ON "payments" USING btree ("recipient_platform","recipient_x_user_id") WHERE "payments"."route" = 'escrow' and "payments"."status" = 'held';--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_recipient_platform_known" CHECK ("payments"."recipient_platform" in ('x', 'farcaster'));--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_reply_claim_on_x" CHECK ("payments"."recipient_platform" = 'x' or not "payments"."reply_claim");--> statement-breakpoint
ALTER TABLE "x_claim_sessions" ADD CONSTRAINT "x_claim_sessions_platform_known" CHECK ("x_claim_sessions"."platform" in ('x', 'farcaster'));