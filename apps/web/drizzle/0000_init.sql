CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sender_user_id" text NOT NULL,
	"idempotency_key" uuid NOT NULL,
	"request_fingerprint" text NOT NULL,
	"recipient_x_user_id" text NOT NULL,
	"recipient_handle" text NOT NULL,
	"recipient_user_id" text,
	"route" text NOT NULL,
	"status" text NOT NULL,
	"token_address" text NOT NULL,
	"amount_units" numeric(78, 0) NOT NULL,
	"fee_units" numeric(78, 0) DEFAULT 0 NOT NULL,
	"escrow_salt" text,
	"escrow_recipient_key" text,
	"escrow_deposit_id" numeric(78, 0),
	"expires_at" timestamp with time zone,
	"claim_token_hash" text,
	"circle_approve_tx_id" text,
	"circle_tx_id" text,
	"tx_hash" text,
	"claimed_to" text,
	"claim_tx_hash" text,
	"refund_tx_hash" text,
	"failure_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payments_escrow_deposit_id_unique" UNIQUE("escrow_deposit_id"),
	CONSTRAINT "payments_claim_token_hash_unique" UNIQUE("claim_token_hash"),
	CONSTRAINT "payments_sender_idempotency_key" UNIQUE("sender_user_id","idempotency_key"),
	CONSTRAINT "payments_route_known" CHECK ("payments"."route" in ('direct', 'escrow')),
	CONSTRAINT "payments_amount_positive" CHECK ("payments"."amount_units" > 0),
	CONSTRAINT "payments_fee_non_negative" CHECK ("payments"."fee_units" >= 0),
	CONSTRAINT "payments_recipient_x_user_id_format" CHECK (recipient_x_user_id ~ '^[0-9]{1,19}$'),
	CONSTRAINT "payments_token_address_format" CHECK (token_address ~ '^0x[0-9a-f]{40}$'),
	CONSTRAINT "payments_claimed_to_format" CHECK (claimed_to is null or claimed_to ~ '^0x[0-9a-f]{40}$'),
	CONSTRAINT "payments_hash_formats" CHECK ((escrow_salt is null or escrow_salt ~ '^0x[0-9a-f]{64}$') and (escrow_recipient_key is null or escrow_recipient_key ~ '^0x[0-9a-f]{64}$') and (tx_hash is null or tx_hash ~ '^0x[0-9a-f]{64}$') and (claim_tx_hash is null or claim_tx_hash ~ '^0x[0-9a-f]{64}$') and (refund_tx_hash is null or refund_tx_hash ~ '^0x[0-9a-f]{64}$') and (claim_token_hash is null or claim_token_hash ~ '^[0-9a-f]{64}$')),
	CONSTRAINT "payments_direct_shape" CHECK ("payments"."route" <> 'direct' or (
        "payments"."status" in ('pending', 'completed', 'failed')
        and "payments"."recipient_user_id" is not null
        and "payments"."escrow_salt" is null and "payments"."escrow_recipient_key" is null and "payments"."escrow_deposit_id" is null
        and "payments"."expires_at" is null and "payments"."claim_token_hash" is null and "payments"."claimed_to" is null
      )),
	CONSTRAINT "payments_escrow_shape" CHECK ("payments"."route" <> 'escrow' or (
        "payments"."status" in ('pending', 'held', 'claimed', 'refunded', 'failed')
        and "payments"."escrow_salt" is not null and "payments"."escrow_recipient_key" is not null and "payments"."expires_at" is not null
      )),
	CONSTRAINT "payments_deposit_recorded" CHECK ("payments"."status" not in ('held', 'claimed', 'refunded') or "payments"."escrow_deposit_id" is not null),
	CONSTRAINT "payments_claim_destination" CHECK ("payments"."status" <> 'claimed' or "payments"."claimed_to" is not null)
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"user_id" text PRIMARY KEY NOT NULL,
	"daily_limit_units" numeric(78, 0) NOT NULL,
	"passkey_threshold_units" numeric(78, 0) NOT NULL,
	"reply_claim_enabled" boolean NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "settings_daily_limit_non_negative" CHECK ("settings"."daily_limit_units" >= 0),
	CONSTRAINT "settings_passkey_threshold_non_negative" CHECK ("settings"."passkey_threshold_units" >= 0)
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "wallets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"circle_wallet_id" text NOT NULL,
	"circle_idempotency_key" uuid NOT NULL,
	"address" text NOT NULL,
	"blockchain" text DEFAULT 'ARC-TESTNET' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wallets_user_id_unique" UNIQUE("user_id"),
	CONSTRAINT "wallets_circle_wallet_id_unique" UNIQUE("circle_wallet_id"),
	CONSTRAINT "wallets_circle_idempotency_key_unique" UNIQUE("circle_idempotency_key"),
	CONSTRAINT "wallets_address_unique" UNIQUE("address"),
	CONSTRAINT "wallets_address_format" CHECK (address ~ '^0x[0-9a-f]{40}$'),
	CONSTRAINT "wallets_blockchain" CHECK ("wallets"."blockchain" = 'ARC-TESTNET')
);
--> statement-breakpoint
CREATE TABLE "x_identities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"x_user_id" text NOT NULL,
	"username" text NOT NULL,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"unlinked_at" timestamp with time zone,
	CONSTRAINT "x_identities_x_user_id_format" CHECK (x_user_id ~ '^[0-9]{1,19}$')
);
--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_sender_user_id_users_id_fk" FOREIGN KEY ("sender_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_recipient_user_id_users_id_fk" FOREIGN KEY ("recipient_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settings" ADD CONSTRAINT "settings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wallets" ADD CONSTRAINT "wallets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "x_identities" ADD CONSTRAINT "x_identities_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payments_sender_created" ON "payments" USING btree ("sender_user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "payments_recipient_user" ON "payments" USING btree ("recipient_user_id");--> statement-breakpoint
CREATE INDEX "payments_held_by_x_user" ON "payments" USING btree ("recipient_x_user_id") WHERE "payments"."route" = 'escrow' and "payments"."status" = 'held';--> statement-breakpoint
CREATE INDEX "payments_expiry" ON "payments" USING btree ("expires_at") WHERE "payments"."status" = 'held';--> statement-breakpoint
CREATE UNIQUE INDEX "x_identities_active_x_user" ON "x_identities" USING btree ("x_user_id") WHERE "x_identities"."unlinked_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "x_identities_active_user" ON "x_identities" USING btree ("user_id") WHERE "x_identities"."unlinked_at" is null;