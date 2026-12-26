CREATE TABLE "relayer_dispatches" (
	"signer" text NOT NULL,
	"operation_id" uuid PRIMARY KEY NOT NULL,
	"nonce" bigint NOT NULL,
	"tx_hash" text NOT NULL,
	"signed_tx" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "relayer_dispatches" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE UNIQUE INDEX "relayer_dispatches_signer_nonce" ON "relayer_dispatches" USING btree ("signer","nonce");