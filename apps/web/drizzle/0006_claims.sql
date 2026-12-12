CREATE TABLE "x_claim_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token_hash" text NOT NULL,
	"x_user_id" text NOT NULL,
	"username" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "x_claim_sessions_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "x_claim_sessions_token_hash_format" CHECK (token_hash ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "x_claim_sessions_x_user_id_format" CHECK (x_user_id ~ '^[0-9]{1,19}$')
);
--> statement-breakpoint
ALTER TABLE "x_oauth_flows" ALTER COLUMN "user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "claim_signature" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "claim_deadline" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "x_oauth_flows" ADD COLUMN "purpose" text DEFAULT 'link' NOT NULL;--> statement-breakpoint
ALTER TABLE "x_oauth_flows" ADD COLUMN "return_path" text;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_claim_signature_format" CHECK (claim_signature is null or claim_signature ~ '^0x[0-9a-f]{130}$');--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_claim_signature_complete" CHECK (("payments"."claim_signature" is null) = ("payments"."claim_deadline" is null));--> statement-breakpoint
ALTER TABLE "x_oauth_flows" ADD CONSTRAINT "x_oauth_flows_purpose_known" CHECK ("x_oauth_flows"."purpose" in ('link', 'claim'));--> statement-breakpoint
ALTER TABLE "x_oauth_flows" ADD CONSTRAINT "x_oauth_flows_purpose_shape" CHECK (("x_oauth_flows"."purpose" = 'link' and "x_oauth_flows"."user_id" is not null and "x_oauth_flows"."return_path" is null) or ("x_oauth_flows"."purpose" = 'claim' and "x_oauth_flows"."user_id" is null));--> statement-breakpoint
ALTER TABLE "x_oauth_flows" ADD CONSTRAINT "x_oauth_flows_return_path" CHECK (return_path is null or return_path ~ '^/claim(/[A-Za-z0-9_-]{43})?$');