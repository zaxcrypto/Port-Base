ALTER TABLE "payments" ADD COLUMN "claim_circle_tx_id" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "refund_circle_tx_id" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "refund_attempts" integer DEFAULT 0 NOT NULL;