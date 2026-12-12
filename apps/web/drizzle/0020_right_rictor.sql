CREATE TABLE "admin_audit_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"admin_user_id" text NOT NULL,
	"admin_email" text NOT NULL,
	"action" text NOT NULL,
	"details" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bridge_chain_rules" (
	"chain_id" text PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"auto_mint_enabled" boolean DEFAULT true NOT NULL,
	"max_single_mint_cents" integer DEFAULT 10 NOT NULL,
	"daily_cap_cents" integer DEFAULT 1000 NOT NULL,
	"min_relayer_reserve_cents" integer DEFAULT 1000 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bridge_daily_spend" (
	"day_utc" text NOT NULL,
	"chain_id" text NOT NULL,
	"spent_cents" integer DEFAULT 0 NOT NULL,
	"mint_count" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bridge_daily_spend_day_utc_chain_id_pk" PRIMARY KEY("day_utc","chain_id")
);
--> statement-breakpoint
CREATE TABLE "bridge_settings" (
	"id" text PRIMARY KEY DEFAULT 'default' NOT NULL,
	"bridge_enabled" boolean DEFAULT true NOT NULL,
	"auto_mint_enabled" boolean DEFAULT true NOT NULL,
	"min_auto_mint_usdc_units" numeric(78, 0) DEFAULT '1000000' NOT NULL,
	"max_daily_user_auto_mints" integer DEFAULT 5 NOT NULL,
	"sponsor_solana_ata_rent" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bridge_transfers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"burn_tx_hash" text NOT NULL,
	"source_chain" text NOT NULL,
	"dest_chain" text NOT NULL,
	"amount_units" numeric(78, 0) NOT NULL,
	"recipient" text NOT NULL,
	"is_manual_claim" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'burned' NOT NULL,
	"mint_tx_hash" text,
	"sponsored_gas_cents" integer DEFAULT 0 NOT NULL,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bridge_transfers_burn_tx_hash_unique" UNIQUE("burn_tx_hash")
);
--> statement-breakpoint
ALTER TABLE "admin_audit_logs" ADD CONSTRAINT "admin_audit_logs_admin_user_id_users_id_fk" FOREIGN KEY ("admin_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bridge_transfers" ADD CONSTRAINT "bridge_transfers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "admin_audit_logs_created" ON "admin_audit_logs" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "bridge_transfers_user_created" ON "bridge_transfers" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "bridge_transfers_status_created" ON "bridge_transfers" USING btree ("status","created_at");