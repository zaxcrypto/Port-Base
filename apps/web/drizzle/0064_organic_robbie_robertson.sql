DROP INDEX "wallets_mode_address_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "wallets_mode_address_uidx" ON "wallets" USING btree ("network_mode","address");