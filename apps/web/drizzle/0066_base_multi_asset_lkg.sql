ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "token_symbol" text DEFAULT 'USDC' NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "token_decimals" integer DEFAULT 6 NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "buy_token" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "buy_amount" text;--> statement-breakpoint
ALTER TABLE "wallets" ADD COLUMN IF NOT EXISTS "last_synced_usdc" text;