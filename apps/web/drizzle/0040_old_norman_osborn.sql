ALTER TABLE "bridge_transfers" ADD COLUMN "reserved_gas_wei" numeric(78, 0) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "bridge_transfers" ADD COLUMN "mint_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "bridge_transfers" ADD COLUMN "next_attempt_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bridge_transfers" ADD COLUMN "idempotency_key" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "bridge_transfers_user_idem_uidx" ON "bridge_transfers" USING btree ("user_id","idempotency_key") WHERE "bridge_transfers"."idempotency_key" is not null;