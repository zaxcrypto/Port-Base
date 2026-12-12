CREATE TABLE "x_oauth_flows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"cookie_hash" text NOT NULL,
	"state" text NOT NULL,
	"code_verifier" text NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	CONSTRAINT "x_oauth_flows_cookie_hash_unique" UNIQUE("cookie_hash"),
	CONSTRAINT "x_oauth_flows_cookie_hash_format" CHECK (cookie_hash ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "x_oauth_flows" ADD CONSTRAINT "x_oauth_flows_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;