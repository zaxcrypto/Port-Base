CREATE TABLE "gateway_deposits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"source_chain" text NOT NULL,
	"source_domain" integer NOT NULL,
	"depositor" text NOT NULL,
	"token" text DEFAULT 'USDC' NOT NULL,
	"amount_units" numeric(78, 0) NOT NULL,
	"tx_hash" text,
	"circle_tx_id" text,
	"circle_approve_tx_id" text,
	"status" text DEFAULT 'submitted' NOT NULL,
	"error_message" text,
	"finalized_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gateway_deposits_tx_hash_unique" UNIQUE("tx_hash")
);
--> statement-breakpoint
CREATE TABLE "gateway_mints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"source_chain" text NOT NULL,
	"source_domain" integer NOT NULL,
	"dest_chain" text NOT NULL,
	"dest_domain" integer NOT NULL,
	"depositor" text NOT NULL,
	"recipient" text NOT NULL,
	"token" text DEFAULT 'USDC' NOT NULL,
	"amount_units" numeric(78, 0) NOT NULL,
	"receive_units" numeric(78, 0) NOT NULL,
	"platform_fee_units" numeric(78, 0) DEFAULT '0' NOT NULL,
	"gas_fee_units" numeric(78, 0) DEFAULT '0' NOT NULL,
	"burn_intent_json" jsonb,
	"burn_signature" text,
	"transfer_id" text,
	"attestation" text,
	"attestation_sig" text,
	"mint_tx_hash" text,
	"use_forwarder" boolean DEFAULT false NOT NULL,
	"retry_count" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'signed' NOT NULL,
	"error_message" text,
	"finalized_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "gateway_deposits" ADD CONSTRAINT "gateway_deposits_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gateway_mints" ADD CONSTRAINT "gateway_mints_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "gateway_deposits_user_created" ON "gateway_deposits" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "gateway_deposits_status_created" ON "gateway_deposits" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "gateway_mints_user_created" ON "gateway_mints" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "gateway_mints_status_created" ON "gateway_mints" USING btree ("status","created_at");