CREATE TABLE "arc_daily_user_quota" (
	"user_id" text NOT NULL,
	"day_utc" text NOT NULL,
	"used_count" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "arc_daily_user_quota_user_id_day_utc_pk" PRIMARY KEY("user_id","day_utc"),
	CONSTRAINT "arc_daily_user_quota_non_negative" CHECK ("arc_daily_user_quota"."used_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "relayer_gas_reservations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"chain_id" text NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"reserved_wei" numeric(78, 0) NOT NULL,
	"actual_wei" numeric(78, 0),
	"actual_cost_cents" integer,
	"status" text DEFAULT 'active' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "relayer_gas_reservations_status_known" CHECK ("relayer_gas_reservations"."status" in ('active', 'consumed', 'released'))
);
--> statement-breakpoint
ALTER TABLE "bridge_transfers" ADD COLUMN "source_gas_fee_units" numeric(78, 0) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "bridge_transfers" ADD COLUMN "dest_gas_fee_units" numeric(78, 0) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "crypto_transfers" ADD COLUMN "recipient_units" numeric(78, 0);--> statement-breakpoint
ALTER TABLE "crypto_transfers" ADD COLUMN "wallet_debit_units" numeric(78, 0);--> statement-breakpoint
ALTER TABLE "crypto_transfers" ADD COLUMN "fee_units" numeric(78, 0) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "crypto_transfers" ADD COLUMN "gas_fee_units" numeric(78, 0) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "crypto_transfers" ADD COLUMN "platform_fee_units" numeric(78, 0) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "crypto_transfers" ADD COLUMN "fee_mode" text DEFAULT 'sponsored' NOT NULL;--> statement-breakpoint
ALTER TABLE "crypto_transfers" ADD COLUMN "sponsored_gas_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "fazer_transfers" ADD COLUMN "recipient_units" numeric(78, 0);--> statement-breakpoint
ALTER TABLE "fazer_transfers" ADD COLUMN "wallet_debit_units" numeric(78, 0);--> statement-breakpoint
ALTER TABLE "fazer_transfers" ADD COLUMN "fee_units" numeric(78, 0) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "fazer_transfers" ADD COLUMN "gas_fee_units" numeric(78, 0) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "fazer_transfers" ADD COLUMN "platform_fee_units" numeric(78, 0) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "fazer_transfers" ADD COLUMN "fee_mode" text DEFAULT 'sponsored' NOT NULL;--> statement-breakpoint
ALTER TABLE "fazer_transfers" ADD COLUMN "sponsored_gas_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "gateway_deposits" ADD COLUMN "gas_fee_units" numeric(78, 0) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "gateway_deposits" ADD COLUMN "sponsored_gas_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "arc_daily_user_quota" ADD CONSTRAINT "arc_daily_user_quota_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relayer_gas_reservations" ADD CONSTRAINT "relayer_gas_reservations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "relayer_gas_reservations_user_kind_key_uidx" ON "relayer_gas_reservations" USING btree ("user_id","kind","idempotency_key");--> statement-breakpoint
CREATE INDEX "relayer_gas_reservations_active_chain_idx" ON "relayer_gas_reservations" USING btree ("chain_id","status","expires_at");--> statement-breakpoint
ALTER TABLE "crypto_transfers" ADD CONSTRAINT "crypto_transfers_fee_mode_known" CHECK ("crypto_transfers"."fee_mode" in ('sponsored', 'added_on_top', 'deducted_from_amount'));--> statement-breakpoint
ALTER TABLE "fazer_transfers" ADD CONSTRAINT "fazer_transfers_fee_mode_known" CHECK ("fazer_transfers"."fee_mode" in ('sponsored', 'added_on_top', 'deducted_from_amount'));