CREATE TABLE "tma_handoffs" (
	"token" text PRIMARY KEY NOT NULL,
	"telegram_user_id" text NOT NULL,
	"user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"exchange_code_hash" text,
	CONSTRAINT "tma_handoffs_exchange_code_hash_unique" UNIQUE("exchange_code_hash"),
	CONSTRAINT "tma_handoffs_token_format" CHECK (token ~ '^[A-Za-z0-9_-]{43}$'),
	CONSTRAINT "tma_handoffs_telegram_user_id_format" CHECK (telegram_user_id ~ '^[1-9][0-9]{0,15}$'),
	CONSTRAINT "tma_handoffs_exchange_code_hash_format" CHECK (exchange_code_hash is null or exchange_code_hash ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "via_telegram" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "tma_handoffs" ADD CONSTRAINT "tma_handoffs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tma_handoffs_expiry" ON "tma_handoffs" USING btree ("expires_at");