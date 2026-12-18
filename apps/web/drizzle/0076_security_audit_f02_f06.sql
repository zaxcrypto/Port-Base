CREATE TABLE "deleted_wallet_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"network_mode" text DEFAULT 'mainnet' NOT NULL,
	"provider" text NOT NULL,
	"address" text NOT NULL,
	"deleted_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "used_swap_quote_jtis" (
	"jti" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "deleted_wallet_records_user_idx" ON "deleted_wallet_records" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "used_swap_quote_jtis_expires_idx" ON "used_swap_quote_jtis" USING btree ("expires_at");