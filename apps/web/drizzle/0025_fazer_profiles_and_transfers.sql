CREATE TABLE "chain_wallets" (
	"user_id" text NOT NULL,
	"chain" text NOT NULL,
	"circle_wallet_id" text NOT NULL,
	"address" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chain_wallets_user_id_chain_pk" PRIMARY KEY("user_id","chain"),
	CONSTRAINT "chain_wallets_circle_wallet_id_unique" UNIQUE("circle_wallet_id")
);
--> statement-breakpoint
CREATE TABLE "fazer_transfers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sender_user_id" text NOT NULL,
	"recipient_user_id" text NOT NULL,
	"recipient_username" text NOT NULL,
	"idempotency_key" uuid NOT NULL,
	"chain" text NOT NULL,
	"sender_address" text NOT NULL,
	"recipient_address" text NOT NULL,
	"amount_units" numeric(78, 0) NOT NULL,
	"tx_hash" text,
	"circle_tx_id" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fazer_transfers_amount_positive" CHECK ("fazer_transfers"."amount_units" > 0),
	CONSTRAINT "fazer_transfers_no_self_send" CHECK ("fazer_transfers"."sender_user_id" <> "fazer_transfers"."recipient_user_id")
);
--> statement-breakpoint
CREATE TABLE "profiles" (
	"user_id" text PRIMARY KEY NOT NULL,
	"username" text NOT NULL,
	"display_name" text NOT NULL,
	"avatar_url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "profiles_username_format" CHECK (username ~ '^[a-z0-9](?:[a-z0-9_.]{1,18}[a-z0-9])$'),
	CONSTRAINT "profiles_username_no_consecutive_punct" CHECK (username !~ '(\.\.|__|\._|_\.)')
);
--> statement-breakpoint
ALTER TABLE "chain_wallets" ADD CONSTRAINT "chain_wallets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fazer_transfers" ADD CONSTRAINT "fazer_transfers_sender_user_id_users_id_fk" FOREIGN KEY ("sender_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fazer_transfers" ADD CONSTRAINT "fazer_transfers_recipient_user_id_users_id_fk" FOREIGN KEY ("recipient_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chain_wallets_address_idx" ON "chain_wallets" USING btree ("address");--> statement-breakpoint
CREATE UNIQUE INDEX "fazer_transfers_sender_idem_uidx" ON "fazer_transfers" USING btree ("sender_user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "fazer_transfers_sender_created_idx" ON "fazer_transfers" USING btree ("sender_user_id","created_at");--> statement-breakpoint
CREATE INDEX "fazer_transfers_recipient_created_idx" ON "fazer_transfers" USING btree ("recipient_user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "profiles_username_lower_uidx" ON "profiles" USING btree (lower("username"));