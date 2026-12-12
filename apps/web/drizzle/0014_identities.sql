-- One table of linked accounts for every platform (#98), keyed by (platform, account ID), and OAuth
-- sign-ins that say which platform they are for. The links in x_identities and farcaster_identities are
-- copied in. The version running during the deploy still writes to those two tables, so a trigger
-- mirrors each of its writes here until it is gone; the next migration drops the old tables and their
-- triggers. Its OAuth sign-ins are all X's, which the new column's default says.
CREATE TABLE "identities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"platform" text NOT NULL,
	"account_id" text NOT NULL,
	"username" text NOT NULL,
	"account_created_at" timestamp with time zone,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"unlinked_at" timestamp with time zone,
	CONSTRAINT "identities_platform_known" CHECK ("identities"."platform" in ('x', 'farcaster')),
	CONSTRAINT "identities_account_id_format" CHECK (account_id ~ '^[0-9]{1,19}$')
);
--> statement-breakpoint
ALTER TABLE "x_oauth_flows" ADD COLUMN "platform" text DEFAULT 'x' NOT NULL;--> statement-breakpoint
ALTER TABLE "identities" ADD CONSTRAINT "identities_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "identities_active_account" ON "identities" USING btree ("platform","account_id") WHERE "identities"."unlinked_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "identities_active_user" ON "identities" USING btree ("user_id","platform") WHERE "identities"."unlinked_at" is null;--> statement-breakpoint
ALTER TABLE "x_oauth_flows" ADD CONSTRAINT "x_oauth_flows_platform_known" CHECK ("x_oauth_flows"."platform" in ('x', 'farcaster'));--> statement-breakpoint
INSERT INTO "identities" ("id", "user_id", "platform", "account_id", "username", "account_created_at", "linked_at", "unlinked_at")
SELECT "id", "user_id", 'x', "x_user_id", "username", "account_created_at", "linked_at", "unlinked_at" FROM "x_identities";--> statement-breakpoint
INSERT INTO "identities" ("id", "user_id", "platform", "account_id", "username", "account_created_at", "linked_at", "unlinked_at")
SELECT "id", "user_id", 'farcaster', "fid", "username", "account_created_at", "linked_at", "unlinked_at" FROM "farcaster_identities";--> statement-breakpoint
CREATE FUNCTION "mirror_x_identity"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	INSERT INTO "identities" ("id", "user_id", "platform", "account_id", "username", "account_created_at", "linked_at", "unlinked_at")
	VALUES (NEW."id", NEW."user_id", 'x', NEW."x_user_id", NEW."username", NEW."account_created_at", NEW."linked_at", NEW."unlinked_at")
	ON CONFLICT ("id") DO UPDATE SET "username" = EXCLUDED."username", "account_created_at" = EXCLUDED."account_created_at", "unlinked_at" = EXCLUDED."unlinked_at";
	RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER "x_identities_mirror" AFTER INSERT OR UPDATE ON "x_identities" FOR EACH ROW EXECUTE FUNCTION "mirror_x_identity"();--> statement-breakpoint
CREATE FUNCTION "mirror_farcaster_identity"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	INSERT INTO "identities" ("id", "user_id", "platform", "account_id", "username", "account_created_at", "linked_at", "unlinked_at")
	VALUES (NEW."id", NEW."user_id", 'farcaster', NEW."fid", NEW."username", NEW."account_created_at", NEW."linked_at", NEW."unlinked_at")
	ON CONFLICT ("id") DO UPDATE SET "username" = EXCLUDED."username", "account_created_at" = EXCLUDED."account_created_at", "unlinked_at" = EXCLUDED."unlinked_at";
	RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER "farcaster_identities_mirror" AFTER INSERT OR UPDATE ON "farcaster_identities" FOR EACH ROW EXECUTE FUNCTION "mirror_farcaster_identity"();
