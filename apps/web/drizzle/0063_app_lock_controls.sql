ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "app_lock_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "app_lock_timeout_minutes" integer DEFAULT 30 NOT NULL;--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "user_app_lock_state" (
	"user_id" text PRIMARY KEY NOT NULL,
	"locked_at" timestamp with time zone,
	"unlocked_at" timestamp with time zone,
	"last_activity_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint

DO $$ BEGIN
	ALTER TABLE "user_app_lock_state" ADD CONSTRAINT "user_app_lock_state_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
	WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
	ALTER TABLE "settings" ADD CONSTRAINT "settings_app_lock_timeout_known" CHECK ("settings"."app_lock_timeout_minutes" in (30, 60, 120, 300));
EXCEPTION
	WHEN duplicate_object THEN null;
END $$;
