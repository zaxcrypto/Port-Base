ALTER TABLE "payments" DROP CONSTRAINT "payments_direct_shape";--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "claim_password_hash" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "claim_password_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "claim_password_locked_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "is_private" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "claim_chain" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "claim_external_address" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "claim_bridge_tx_hash" text;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_password_attempts_non_negative" CHECK ("payments"."claim_password_attempts" >= 0);--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_password_no_reply_claim" CHECK ("payments"."claim_password_hash" is null or not "payments"."reply_claim");--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_private_no_reply_claim" CHECK (not "payments"."is_private" or not "payments"."reply_claim");--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_direct_shape" CHECK ("payments"."route" <> 'direct' or (
        "payments"."status" in ('pending', 'completed', 'failed')
        and "payments"."recipient_user_id" is not null
        and "payments"."escrow_salt" is null and "payments"."escrow_recipient_key" is null and "payments"."escrow_deposit_id" is null
        and "payments"."expires_at" is null and "payments"."claim_token_hash" is null and "payments"."claimed_to" is null
        and "payments"."refund_days" is null and not "payments"."reply_claim" and "payments"."escrow_address" is null
        and "payments"."claim_password_hash" is null and not "payments"."is_private"
        and "payments"."claim_chain" is null and "payments"."claim_external_address" is null and "payments"."claim_bridge_tx_hash" is null
      ));