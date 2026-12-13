CREATE TABLE "smart_account_gas_topups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"smart_account_address" text NOT NULL,
	"amount_wei" text NOT NULL,
	"tx_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "smart_account_gas_topups" ADD CONSTRAINT "smart_account_gas_topups_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "smart_account_gas_topups_user_day" ON "smart_account_gas_topups" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "smart_account_gas_topups_account" ON "smart_account_gas_topups" USING btree ("smart_account_address");