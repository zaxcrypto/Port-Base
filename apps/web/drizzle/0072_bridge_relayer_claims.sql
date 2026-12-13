CREATE TABLE "bridge_relayer_claims" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"network_mode" text DEFAULT 'mainnet' NOT NULL,
	"dest_chain" text NOT NULL,
	"mint_tx_hash" text,
	"amount_units" text DEFAULT '0' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "bridge_relayer_claims" ADD CONSTRAINT "bridge_relayer_claims_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bridge_relayer_claims_user_day" ON "bridge_relayer_claims" USING btree ("user_id","network_mode","created_at");--> statement-breakpoint
CREATE INDEX "bridge_relayer_claims_chain_day" ON "bridge_relayer_claims" USING btree ("dest_chain","network_mode","created_at");