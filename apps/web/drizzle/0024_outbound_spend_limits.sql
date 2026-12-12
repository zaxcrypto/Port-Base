CREATE TABLE "daily_spend" (
	"user_id" text NOT NULL,
	"day_utc" text NOT NULL,
	"spent_units" numeric(78, 0) DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "daily_spend_user_id_day_utc_pk" PRIMARY KEY("user_id","day_utc"),
	CONSTRAINT "daily_spend_non_negative" CHECK ("daily_spend"."spent_units" >= 0)
);
--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "apply_limits_internal" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "daily_spend" ADD CONSTRAINT "daily_spend_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;