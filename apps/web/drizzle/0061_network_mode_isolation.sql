CREATE TABLE "circle_webhook_events" (
	"network_mode" text DEFAULT 'mainnet' NOT NULL,
	"notification_id" text NOT NULL,
	"subscription_type" text NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "circle_webhook_events_network_mode_notification_id_pk" PRIMARY KEY("network_mode","notification_id"),
	CONSTRAINT "circle_webhook_events_network_mode_known" CHECK ("circle_webhook_events"."network_mode" in ('mainnet', 'testnet'))
);
--> statement-breakpoint

-- Add the isolation column first. The schema default is mainnet for all future rows, as required.
ALTER TABLE "arc_daily_user_quota" ADD COLUMN "network_mode" text DEFAULT 'mainnet' NOT NULL;--> statement-breakpoint
ALTER TABLE "bridge_chain_rules" ADD COLUMN "network_mode" text DEFAULT 'mainnet' NOT NULL;--> statement-breakpoint
ALTER TABLE "bridge_daily_spend" ADD COLUMN "network_mode" text DEFAULT 'mainnet' NOT NULL;--> statement-breakpoint
ALTER TABLE "bridge_settings" ADD COLUMN "network_mode" text DEFAULT 'mainnet' NOT NULL;--> statement-breakpoint
ALTER TABLE "bridge_transfers" ADD COLUMN "network_mode" text DEFAULT 'mainnet' NOT NULL;--> statement-breakpoint
ALTER TABLE "chain_wallets" ADD COLUMN "network_mode" text DEFAULT 'mainnet' NOT NULL;--> statement-breakpoint
ALTER TABLE "crypto_transfers" ADD COLUMN "network_mode" text DEFAULT 'mainnet' NOT NULL;--> statement-breakpoint
ALTER TABLE "daily_spend" ADD COLUMN "network_mode" text DEFAULT 'mainnet' NOT NULL;--> statement-breakpoint
ALTER TABLE "escrow_events" ADD COLUMN "network_mode" text DEFAULT 'mainnet' NOT NULL;--> statement-breakpoint
ALTER TABLE "fazer_transfers" ADD COLUMN "network_mode" text DEFAULT 'mainnet' NOT NULL;--> statement-breakpoint
ALTER TABLE "gateway_deposits" ADD COLUMN "network_mode" text DEFAULT 'mainnet' NOT NULL;--> statement-breakpoint
ALTER TABLE "gateway_mints" ADD COLUMN "network_mode" text DEFAULT 'mainnet' NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "network_mode" text DEFAULT 'mainnet' NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "network_mode" text DEFAULT 'mainnet' NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_verification_intents" ADD COLUMN "network_mode" text DEFAULT 'mainnet' NOT NULL;--> statement-breakpoint
ALTER TABLE "relayer_gas_reservations" ADD COLUMN "network_mode" text DEFAULT 'mainnet' NOT NULL;--> statement-breakpoint
ALTER TABLE "telegram_pending_approvals" ADD COLUMN "network_mode" text DEFAULT 'mainnet' NOT NULL;--> statement-breakpoint
ALTER TABLE "wallets" ADD COLUMN "network_mode" text DEFAULT 'mainnet' NOT NULL;--> statement-breakpoint
ALTER TABLE "x_claim_mentions" ADD COLUMN "network_mode" text DEFAULT 'mainnet' NOT NULL;--> statement-breakpoint
ALTER TABLE "x_mentions" ADD COLUMN "network_mode" text DEFAULT 'mainnet' NOT NULL;--> statement-breakpoint

-- Correct the provisional mainnet default for rows created before this migration. Every pre-existing
-- row belongs to the deployed ARC-TESTNET topology; labeling those rows mainnet would be cryptographically false.
-- New rows still default to mainnet unless a mode is explicitly supplied.
UPDATE "arc_daily_user_quota" SET "network_mode" = 'testnet';--> statement-breakpoint
UPDATE "bridge_chain_rules" SET "network_mode" = 'testnet';--> statement-breakpoint
UPDATE "bridge_daily_spend" SET "network_mode" = 'testnet';--> statement-breakpoint
UPDATE "bridge_settings" SET "network_mode" = 'testnet';--> statement-breakpoint
UPDATE "bridge_transfers" SET "network_mode" = 'testnet';--> statement-breakpoint
UPDATE "chain_wallets" SET "network_mode" = 'testnet';--> statement-breakpoint
UPDATE "crypto_transfers" SET "network_mode" = 'testnet';--> statement-breakpoint
UPDATE "daily_spend" SET "network_mode" = 'testnet';--> statement-breakpoint
UPDATE "escrow_events" SET "network_mode" = 'testnet';--> statement-breakpoint
UPDATE "fazer_transfers" SET "network_mode" = 'testnet';--> statement-breakpoint
UPDATE "gateway_deposits" SET "network_mode" = 'testnet';--> statement-breakpoint
UPDATE "gateway_mints" SET "network_mode" = 'testnet';--> statement-breakpoint
UPDATE "notifications" SET "network_mode" = 'testnet';--> statement-breakpoint
UPDATE "payments" SET "network_mode" = 'testnet';--> statement-breakpoint
UPDATE "payment_verification_intents" SET "network_mode" = 'testnet';--> statement-breakpoint
UPDATE "relayer_gas_reservations" SET "network_mode" = 'testnet';--> statement-breakpoint
UPDATE "telegram_pending_approvals" SET "network_mode" = 'testnet';--> statement-breakpoint
UPDATE "wallets" SET "network_mode" = 'testnet' WHERE "blockchain" = 'ARC-TESTNET';--> statement-breakpoint
UPDATE "x_claim_mentions" SET "network_mode" = 'testnet';--> statement-breakpoint
UPDATE "x_mentions" SET "network_mode" = 'testnet';--> statement-breakpoint

-- Replace single-mode uniqueness, primary keys, and indexes.
ALTER TABLE "bridge_transfers" DROP CONSTRAINT "bridge_transfers_burn_tx_hash_unique";--> statement-breakpoint
ALTER TABLE "escrow_events" DROP CONSTRAINT "escrow_events_log";--> statement-breakpoint
ALTER TABLE "gateway_deposits" DROP CONSTRAINT "gateway_deposits_tx_hash_unique";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_dedupe_key_unique";--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_claim_code_unique";--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_claim_token_hash_unique";--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_sender_idempotency_key";--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_escrow_deposit";--> statement-breakpoint
ALTER TABLE "wallets" DROP CONSTRAINT "wallets_user_id_unique";--> statement-breakpoint
ALTER TABLE "wallets" DROP CONSTRAINT "wallets_address_unique";--> statement-breakpoint
ALTER TABLE "wallets" DROP CONSTRAINT "wallets_blockchain";--> statement-breakpoint
ALTER TABLE "arc_daily_user_quota" DROP CONSTRAINT "arc_daily_user_quota_user_id_day_utc_pk";--> statement-breakpoint
ALTER TABLE "bridge_chain_rules" DROP CONSTRAINT "bridge_chain_rules_pkey";--> statement-breakpoint
ALTER TABLE "bridge_daily_spend" DROP CONSTRAINT "bridge_daily_spend_day_utc_chain_id_pk";--> statement-breakpoint
ALTER TABLE "bridge_settings" DROP CONSTRAINT "bridge_settings_pkey";--> statement-breakpoint
ALTER TABLE "chain_wallets" DROP CONSTRAINT "chain_wallets_user_id_chain_pk";--> statement-breakpoint
ALTER TABLE "daily_spend" DROP CONSTRAINT "daily_spend_user_id_day_utc_pk";--> statement-breakpoint
ALTER TABLE "x_claim_mentions" DROP CONSTRAINT "x_claim_mentions_pkey";--> statement-breakpoint
ALTER TABLE "x_mentions" DROP CONSTRAINT "x_mentions_pkey";--> statement-breakpoint
DROP INDEX "bridge_transfers_user_created";--> statement-breakpoint
DROP INDEX "bridge_transfers_status_created";--> statement-breakpoint
DROP INDEX "bridge_transfers_user_idem_uidx";--> statement-breakpoint
DROP INDEX "chain_wallets_address_idx";--> statement-breakpoint
DROP INDEX "crypto_transfers_user_idem_uidx";--> statement-breakpoint
DROP INDEX "crypto_transfers_user_created_idx";--> statement-breakpoint
DROP INDEX "escrow_events_deposit";--> statement-breakpoint
DROP INDEX "fazer_transfers_sender_idem_uidx";--> statement-breakpoint
DROP INDEX "fazer_transfers_sender_created_idx";--> statement-breakpoint
DROP INDEX "fazer_transfers_recipient_created_idx";--> statement-breakpoint
DROP INDEX "gateway_deposits_user_created";--> statement-breakpoint
DROP INDEX "gateway_deposits_status_created";--> statement-breakpoint
DROP INDEX "gateway_mints_user_created";--> statement-breakpoint
DROP INDEX "gateway_mints_status_created";--> statement-breakpoint
DROP INDEX "notifications_user_created";--> statement-breakpoint
DROP INDEX "notifications_user_created_desc";--> statement-breakpoint
DROP INDEX "notifications_user_type_created_desc";--> statement-breakpoint
DROP INDEX "payments_sender_created";--> statement-breakpoint
DROP INDEX "payments_recipient_user";--> statement-breakpoint
DROP INDEX "payments_held_by_account";--> statement-breakpoint
DROP INDEX "payments_expiry";--> statement-breakpoint
DROP INDEX "payment_verification_intents_user_created";--> statement-breakpoint
DROP INDEX "payment_verification_intents_status_expires";--> statement-breakpoint
DROP INDEX "relayer_gas_reservations_user_kind_key_uidx";--> statement-breakpoint
DROP INDEX "relayer_gas_reservations_active_chain_idx";--> statement-breakpoint
DROP INDEX "telegram_pending_approvals_user_status";--> statement-breakpoint
DROP INDEX "x_claim_mentions_pending";--> statement-breakpoint
DROP INDEX "x_claim_mentions_claiming";--> statement-breakpoint
DROP INDEX "x_mentions_pending";--> statement-breakpoint
ALTER TABLE "wallets" ALTER COLUMN "blockchain" SET DEFAULT 'ARC';--> statement-breakpoint

-- Re-create primary keys and indexes with network mode inside the key or lookup path.
ALTER TABLE "arc_daily_user_quota" ADD CONSTRAINT "arc_daily_user_quota_user_id_network_mode_day_utc_pk" PRIMARY KEY("user_id","network_mode","day_utc");--> statement-breakpoint
ALTER TABLE "bridge_chain_rules" ADD CONSTRAINT "bridge_chain_rules_network_mode_chain_id_pk" PRIMARY KEY("network_mode","chain_id");--> statement-breakpoint
ALTER TABLE "bridge_daily_spend" ADD CONSTRAINT "bridge_daily_spend_day_utc_network_mode_chain_id_pk" PRIMARY KEY("day_utc","network_mode","chain_id");--> statement-breakpoint
ALTER TABLE "bridge_settings" ADD CONSTRAINT "bridge_settings_id_network_mode_pk" PRIMARY KEY("id","network_mode");--> statement-breakpoint
ALTER TABLE "chain_wallets" ADD CONSTRAINT "chain_wallets_user_id_network_mode_chain_pk" PRIMARY KEY("user_id","network_mode","chain");--> statement-breakpoint
ALTER TABLE "daily_spend" ADD CONSTRAINT "daily_spend_user_id_network_mode_day_utc_pk" PRIMARY KEY("user_id","network_mode","day_utc");--> statement-breakpoint
ALTER TABLE "x_claim_mentions" ADD CONSTRAINT "x_claim_mentions_post_id_network_mode_pk" PRIMARY KEY("post_id","network_mode");--> statement-breakpoint
ALTER TABLE "x_mentions" ADD CONSTRAINT "x_mentions_post_id_network_mode_pk" PRIMARY KEY("post_id","network_mode");--> statement-breakpoint
CREATE INDEX "payment_verification_intents_user_mode_created" ON "payment_verification_intents" USING btree ("user_id","network_mode","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "payment_verification_intents_mode_status_expires" ON "payment_verification_intents" USING btree ("network_mode","status","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "bridge_transfers_mode_burn_tx_uidx" ON "bridge_transfers" USING btree ("network_mode","burn_tx_hash");--> statement-breakpoint
CREATE INDEX "bridge_transfers_user_mode_created" ON "bridge_transfers" USING btree ("user_id","network_mode","created_at");--> statement-breakpoint
CREATE INDEX "bridge_transfers_mode_status_created" ON "bridge_transfers" USING btree ("network_mode","status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "bridge_transfers_user_mode_idem_uidx" ON "bridge_transfers" USING btree ("user_id","network_mode","idempotency_key") WHERE "bridge_transfers"."idempotency_key" is not null;--> statement-breakpoint
CREATE INDEX "chain_wallets_mode_address_idx" ON "chain_wallets" USING btree ("network_mode","address");--> statement-breakpoint
CREATE UNIQUE INDEX "crypto_transfers_user_mode_idem_uidx" ON "crypto_transfers" USING btree ("user_id","network_mode","idempotency_key");--> statement-breakpoint
CREATE INDEX "crypto_transfers_user_mode_created_idx" ON "crypto_transfers" USING btree ("user_id","network_mode","created_at");--> statement-breakpoint
CREATE INDEX "escrow_events_mode_deposit" ON "escrow_events" USING btree ("network_mode","deposit_id");--> statement-breakpoint
CREATE UNIQUE INDEX "fazer_transfers_sender_mode_idem_uidx" ON "fazer_transfers" USING btree ("sender_user_id","network_mode","idempotency_key");--> statement-breakpoint
CREATE INDEX "fazer_transfers_sender_mode_created_idx" ON "fazer_transfers" USING btree ("sender_user_id","network_mode","created_at");--> statement-breakpoint
CREATE INDEX "fazer_transfers_recipient_mode_created_idx" ON "fazer_transfers" USING btree ("recipient_user_id","network_mode","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "gateway_deposits_mode_tx_uidx" ON "gateway_deposits" USING btree ("network_mode","tx_hash") WHERE "gateway_deposits"."tx_hash" is not null;--> statement-breakpoint
CREATE INDEX "gateway_deposits_user_mode_created" ON "gateway_deposits" USING btree ("user_id","network_mode","created_at");--> statement-breakpoint
CREATE INDEX "gateway_deposits_mode_status_created" ON "gateway_deposits" USING btree ("network_mode","status","created_at");--> statement-breakpoint
CREATE INDEX "gateway_mints_user_mode_created" ON "gateway_mints" USING btree ("user_id","network_mode","created_at");--> statement-breakpoint
CREATE INDEX "gateway_mints_mode_status_created" ON "gateway_mints" USING btree ("network_mode","status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_mode_dedupe_uidx" ON "notifications" USING btree ("network_mode","dedupe_key");--> statement-breakpoint
CREATE INDEX "notifications_user_mode_created" ON "notifications" USING btree ("user_id","network_mode","created_at");--> statement-breakpoint
CREATE INDEX "notifications_user_mode_created_desc" ON "notifications" USING btree ("user_id","network_mode","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "notifications_user_mode_type_created_desc" ON "notifications" USING btree ("user_id","network_mode","type","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "payments_mode_claim_code_uidx" ON "payments" USING btree ("network_mode","claim_code") WHERE "payments"."claim_code" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "payments_mode_claim_token_uidx" ON "payments" USING btree ("network_mode","claim_token_hash") WHERE "payments"."claim_token_hash" is not null;--> statement-breakpoint
CREATE INDEX "payments_sender_mode_created" ON "payments" USING btree ("sender_user_id","network_mode","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "payments_recipient_user_mode" ON "payments" USING btree ("recipient_user_id","network_mode");--> statement-breakpoint
CREATE INDEX "payments_mode_held_by_account" ON "payments" USING btree ("network_mode","recipient_platform","recipient_x_user_id") WHERE "payments"."route" = 'escrow' and "payments"."status" = 'held';--> statement-breakpoint
CREATE INDEX "payments_mode_expiry" ON "payments" USING btree ("network_mode","expires_at") WHERE "payments"."status" = 'held';--> statement-breakpoint
CREATE UNIQUE INDEX "relayer_gas_reservations_user_mode_kind_key_uidx" ON "relayer_gas_reservations" USING btree ("user_id","network_mode","kind","idempotency_key");--> statement-breakpoint
CREATE INDEX "relayer_gas_reservations_active_mode_chain_idx" ON "relayer_gas_reservations" USING btree ("network_mode","chain_id","status","expires_at");--> statement-breakpoint
CREATE INDEX "telegram_pending_approvals_user_mode_status" ON "telegram_pending_approvals" USING btree ("user_id","network_mode","status");--> statement-breakpoint
CREATE UNIQUE INDEX "wallets_user_mode_uidx" ON "wallets" USING btree ("user_id","network_mode");--> statement-breakpoint
CREATE INDEX "wallets_user_mode_idx" ON "wallets" USING btree ("user_id","network_mode");--> statement-breakpoint
CREATE INDEX "wallets_mode_address_idx" ON "wallets" USING btree ("network_mode","address");--> statement-breakpoint
CREATE INDEX "x_claim_mentions_mode_pending" ON "x_claim_mentions" USING btree ("network_mode","created_at") WHERE "x_claim_mentions"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "x_claim_mentions_mode_claiming" ON "x_claim_mentions" USING btree ("network_mode","created_at") WHERE "x_claim_mentions"."status" = 'claiming';--> statement-breakpoint
CREATE INDEX "x_mentions_mode_pending" ON "x_mentions" USING btree ("network_mode","created_at") WHERE "x_mentions"."status" = 'pending';--> statement-breakpoint
ALTER TABLE "escrow_events" ADD CONSTRAINT "escrow_events_mode_log" UNIQUE("network_mode","tx_hash","log_index");--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_sender_mode_idempotency_key" UNIQUE("sender_user_id","network_mode","idempotency_key");--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_mode_escrow_deposit" UNIQUE("network_mode","escrow_address","escrow_deposit_id");--> statement-breakpoint

-- Database checks make invalid modes impossible even if application code is bypassed.
ALTER TABLE "arc_daily_user_quota" ADD CONSTRAINT "arc_daily_user_quota_network_mode_known" CHECK ("arc_daily_user_quota"."network_mode" in ('mainnet', 'testnet'));--> statement-breakpoint
ALTER TABLE "bridge_chain_rules" ADD CONSTRAINT "bridge_chain_rules_network_mode_known" CHECK ("bridge_chain_rules"."network_mode" in ('mainnet', 'testnet'));--> statement-breakpoint
ALTER TABLE "bridge_daily_spend" ADD CONSTRAINT "bridge_daily_spend_network_mode_known" CHECK ("bridge_daily_spend"."network_mode" in ('mainnet', 'testnet'));--> statement-breakpoint
ALTER TABLE "bridge_settings" ADD CONSTRAINT "bridge_settings_network_mode_known" CHECK ("bridge_settings"."network_mode" in ('mainnet', 'testnet'));--> statement-breakpoint
ALTER TABLE "bridge_transfers" ADD CONSTRAINT "bridge_transfers_network_mode_known" CHECK ("bridge_transfers"."network_mode" in ('mainnet', 'testnet'));--> statement-breakpoint
ALTER TABLE "chain_wallets" ADD CONSTRAINT "chain_wallets_network_mode_known" CHECK ("chain_wallets"."network_mode" in ('mainnet', 'testnet'));--> statement-breakpoint
ALTER TABLE "crypto_transfers" ADD CONSTRAINT "crypto_transfers_network_mode_known" CHECK ("crypto_transfers"."network_mode" in ('mainnet', 'testnet'));--> statement-breakpoint
ALTER TABLE "daily_spend" ADD CONSTRAINT "daily_spend_network_mode_known" CHECK ("daily_spend"."network_mode" in ('mainnet', 'testnet'));--> statement-breakpoint
ALTER TABLE "escrow_events" ADD CONSTRAINT "escrow_events_network_mode_known" CHECK ("escrow_events"."network_mode" in ('mainnet', 'testnet'));--> statement-breakpoint
ALTER TABLE "fazer_transfers" ADD CONSTRAINT "fazer_transfers_network_mode_known" CHECK ("fazer_transfers"."network_mode" in ('mainnet', 'testnet'));--> statement-breakpoint
ALTER TABLE "gateway_deposits" ADD CONSTRAINT "gateway_deposits_network_mode_known" CHECK ("gateway_deposits"."network_mode" in ('mainnet', 'testnet'));--> statement-breakpoint
ALTER TABLE "gateway_mints" ADD CONSTRAINT "gateway_mints_network_mode_known" CHECK ("gateway_mints"."network_mode" in ('mainnet', 'testnet'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_network_mode_known" CHECK ("notifications"."network_mode" in ('mainnet', 'testnet'));--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_network_mode_known" CHECK ("payments"."network_mode" in ('mainnet', 'testnet'));--> statement-breakpoint
ALTER TABLE "payment_verification_intents" ADD CONSTRAINT "pvi_network_mode_known" CHECK ("payment_verification_intents"."network_mode" in ('mainnet', 'testnet'));--> statement-breakpoint
ALTER TABLE "relayer_gas_reservations" ADD CONSTRAINT "relayer_gas_reservations_network_mode_known" CHECK ("relayer_gas_reservations"."network_mode" in ('mainnet', 'testnet'));--> statement-breakpoint
ALTER TABLE "telegram_pending_approvals" ADD CONSTRAINT "telegram_pending_approvals_network_mode_known" CHECK ("telegram_pending_approvals"."network_mode" in ('mainnet', 'testnet'));--> statement-breakpoint
ALTER TABLE "wallets" ADD CONSTRAINT "wallets_network_mode_known" CHECK ("wallets"."network_mode" in ('mainnet', 'testnet'));--> statement-breakpoint
ALTER TABLE "wallets" ADD CONSTRAINT "wallets_blockchain_mode" CHECK (("wallets"."network_mode" = 'mainnet' and "wallets"."blockchain" = 'ARC') or ("wallets"."network_mode" = 'testnet' and "wallets"."blockchain" = 'ARC-TESTNET'));--> statement-breakpoint
ALTER TABLE "x_claim_mentions" ADD CONSTRAINT "x_claim_mentions_network_mode_known" CHECK ("x_claim_mentions"."network_mode" in ('mainnet', 'testnet'));--> statement-breakpoint
ALTER TABLE "x_mentions" ADD CONSTRAINT "x_mentions_network_mode_known" CHECK ("x_mentions"."network_mode" in ('mainnet', 'testnet'));

ALTER TABLE "settings" ADD COLUMN "selected_network_mode" text DEFAULT 'mainnet' NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD CONSTRAINT "settings_selected_network_mode_known" CHECK ("settings"."selected_network_mode" in ('mainnet', 'testnet'));--> statement-breakpoint
