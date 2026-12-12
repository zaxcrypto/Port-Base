ALTER TABLE "payments" DROP CONSTRAINT "payments_recipient_x_user_id_format";--> statement-breakpoint
ALTER TABLE "crypto_transfers" ADD COLUMN "token_symbol" text DEFAULT 'USDC' NOT NULL;--> statement-breakpoint
ALTER TABLE "crypto_transfers" ADD COLUMN "token_decimals" integer DEFAULT 6 NOT NULL;--> statement-breakpoint
ALTER TABLE "fazer_transfers" ADD COLUMN "token_symbol" text DEFAULT 'USDC' NOT NULL;--> statement-breakpoint
ALTER TABLE "fazer_transfers" ADD COLUMN "token_decimals" integer DEFAULT 6 NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_recipient_x_user_id_format" CHECK (route = 'direct' or recipient_x_user_id ~ '^[0-9]{1,19}$');