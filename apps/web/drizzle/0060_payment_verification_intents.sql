CREATE TABLE IF NOT EXISTS "payment_verification_intents" (
  "id" text PRIMARY KEY NOT NULL,
  "user_id" text NOT NULL,
  "channel" text NOT NULL,
  "recipient_platform" text NOT NULL,
  "recipient_handle_or_address" text NOT NULL,
  "recipient_account_id" text NOT NULL,
  "quoted_fee_units" text NOT NULL,
  "quoted_debit_units" text NOT NULL,
  "quoted_receive_units" text NOT NULL,
  "quoted_sponsored" boolean NOT NULL,
  "amount" text NOT NULL,
  "asset" text DEFAULT 'USDC' NOT NULL,
  "chain" text DEFAULT 'arc' NOT NULL,
  "refund_days" integer DEFAULT 7 NOT NULL,
  "reply_claim" boolean DEFAULT false NOT NULL,
  "is_private" boolean DEFAULT false NOT NULL,
  "idempotency_key" text NOT NULL,
  "payment_id" text,
  "status" text DEFAULT 'pending' NOT NULL,
  "tx_hash" text,
  "error_message" text,
  "expires_at" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "executed_at" timestamp with time zone,
  CONSTRAINT "payment_verification_intents_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade,
  CONSTRAINT "pvi_channel_known" CHECK ("channel" in ('extension', 'telegram', 'mcp')),
  CONSTRAINT "pvi_status_known" CHECK ("status" in ('pending', 'verifying', 'executed', 'cancelled', 'expired', 'failed'))
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payment_verification_intents_user_created" ON "payment_verification_intents" USING btree ("user_id", "created_at" DESC);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payment_verification_intents_status_expires" ON "payment_verification_intents" USING btree ("status", "expires_at");--> statement-breakpoint
ALTER TABLE "payment_verification_intents" ENABLE ROW LEVEL SECURITY;
