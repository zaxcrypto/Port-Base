ALTER TABLE "payments" DROP CONSTRAINT "payments_escrow_deposit_id_unique";--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_direct_shape";--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_escrow_shape";--> statement-breakpoint
ALTER TABLE "escrow_events" ADD COLUMN "escrow_address" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "escrow_address" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "refund_days" integer;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "reply_claim" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Deposits made before this migration used the first escrow, whose refund delay was a fixed 30 days.
UPDATE "payments" SET "refund_days" = 30 WHERE "route" = 'escrow';--> statement-breakpoint
ALTER TABLE "settings" DROP COLUMN "reply_claim_enabled";--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_escrow_deposit" UNIQUE("escrow_address","escrow_deposit_id");--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_escrow_address_format" CHECK (escrow_address is null or escrow_address ~ '^0x[0-9a-f]{40}$');--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_direct_shape" CHECK ("payments"."route" <> 'direct' or (
        "payments"."status" in ('pending', 'completed', 'failed')
        and "payments"."recipient_user_id" is not null
        and "payments"."escrow_salt" is null and "payments"."escrow_recipient_key" is null and "payments"."escrow_deposit_id" is null
        and "payments"."expires_at" is null and "payments"."claim_token_hash" is null and "payments"."claimed_to" is null
        and "payments"."refund_days" is null and not "payments"."reply_claim" and "payments"."escrow_address" is null
      ));--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_escrow_shape" CHECK ("payments"."route" <> 'escrow' or (
        "payments"."status" in ('pending', 'held', 'claimed', 'refunded', 'failed')
        and "payments"."escrow_salt" is not null and "payments"."escrow_recipient_key" is not null and "payments"."expires_at" is not null
        and "payments"."refund_days" is not null and "payments"."refund_days" between 1 and 30
      ));