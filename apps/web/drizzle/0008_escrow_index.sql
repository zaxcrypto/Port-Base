CREATE TABLE "escrow_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tx_hash" text NOT NULL,
	"log_index" integer NOT NULL,
	"block_number" bigint NOT NULL,
	"event" text NOT NULL,
	"deposit_id" numeric(78, 0),
	"args" jsonb NOT NULL,
	"indexed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "escrow_events_log" UNIQUE("tx_hash","log_index"),
	CONSTRAINT "escrow_events_tx_hash_format" CHECK (tx_hash ~ '^0x[0-9a-f]{64}$'),
	CONSTRAINT "escrow_events_event_known" CHECK ("escrow_events"."event" in ('Deposited', 'Claimed', 'Refunded', 'Paid'))
);
--> statement-breakpoint
CREATE TABLE "indexer_cursors" (
	"name" text PRIMARY KEY NOT NULL,
	"block" bigint NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "escrow_events_deposit" ON "escrow_events" USING btree ("deposit_id");