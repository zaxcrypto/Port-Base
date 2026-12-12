CREATE TABLE "push_subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"endpoint" text NOT NULL,
	"p256dh" text NOT NULL,
	"auth" text NOT NULL,
	"user_agent" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "push_subscriptions_endpoint_unique" UNIQUE("endpoint")
);
--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "push_subscriptions_user_enabled" ON "push_subscriptions" USING btree ("user_id","enabled");
--> statement-breakpoint
ALTER TABLE "push_subscriptions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- The owner-read policies below target Supabase's `authenticated` role and `auth.uid()`. On a plain
-- Postgres CI database they don't exist, so the policies apply only where those primitives do.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') AND to_regproc('auth.uid') IS NOT NULL THEN
    EXECUTE 'CREATE POLICY "push_subscriptions_select_own" ON "push_subscriptions" FOR SELECT TO authenticated USING ("user_id" = auth.uid()::text)';
    EXECUTE 'CREATE POLICY "push_subscriptions_insert_own" ON "push_subscriptions" FOR INSERT TO authenticated WITH CHECK ("user_id" = auth.uid()::text)';
    EXECUTE 'CREATE POLICY "push_subscriptions_update_own" ON "push_subscriptions" FOR UPDATE TO authenticated USING ("user_id" = auth.uid()::text) WITH CHECK ("user_id" = auth.uid()::text)';
    EXECUTE 'CREATE POLICY "push_subscriptions_delete_own" ON "push_subscriptions" FOR DELETE TO authenticated USING ("user_id" = auth.uid()::text)';
  END IF;
END $$;