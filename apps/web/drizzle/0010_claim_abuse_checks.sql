ALTER TABLE "payments" ADD COLUMN "claim_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "x_claim_sessions" ADD COLUMN "account_created_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "x_identities" ADD COLUMN "account_created_at" timestamp with time zone;