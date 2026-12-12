ALTER TABLE "x_claim_mentions" DROP CONSTRAINT "x_claim_mentions_status_known";--> statement-breakpoint
ALTER TABLE "x_claim_mentions" ADD COLUMN "claimed_payment_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
CREATE INDEX "x_claim_mentions_claiming" ON "x_claim_mentions" USING btree ("created_at") WHERE "x_claim_mentions"."status" = 'claiming';--> statement-breakpoint
ALTER TABLE "x_claim_mentions" ADD CONSTRAINT "x_claim_mentions_status_known" CHECK ("x_claim_mentions"."status" in ('pending', 'claiming', 'claimed', 'refused', 'ignored'));