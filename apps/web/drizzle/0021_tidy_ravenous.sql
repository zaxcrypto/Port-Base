ALTER TABLE "bridge_chain_rules" ADD COLUMN "platform_fee_bps" integer DEFAULT 5 NOT NULL;--> statement-breakpoint
ALTER TABLE "bridge_chain_rules" ADD COLUMN "recover_gas_fee" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "bridge_settings" ADD COLUMN "gas_buffer_pct" integer DEFAULT 15 NOT NULL;--> statement-breakpoint
ALTER TABLE "bridge_settings" ADD COLUMN "treasury_evm_address" text;--> statement-breakpoint
ALTER TABLE "bridge_settings" ADD COLUMN "treasury_solana_address" text;--> statement-breakpoint
ALTER TABLE "bridge_transfers" ADD COLUMN "fee_units" numeric(78, 0) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "bridge_transfers" ADD COLUMN "gas_fee_units" numeric(78, 0) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "bridge_transfers" ADD COLUMN "platform_fee_units" numeric(78, 0) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "bridge_transfers" ADD COLUMN "fee_tx_hash" text;