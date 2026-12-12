-- Linking Farcaster (#84): a Dots user can link one Farcaster account (its FID), so payments to it land in
-- their wallet at once, and Sign In with Farcaster gains a "link" purpose, bound to the user who started it.
-- Additive, so the version running during a deploy keeps working: its claim sign-ins still fit the new
-- checks, and it never reads the new table.
CREATE TABLE "farcaster_identities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"fid" text NOT NULL,
	"username" text NOT NULL,
	"account_created_at" timestamp with time zone,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"unlinked_at" timestamp with time zone,
	CONSTRAINT "farcaster_identities_fid_format" CHECK (fid ~ '^[0-9]{1,19}$')
);
--> statement-breakpoint
ALTER TABLE "farcaster_sign_ins" DROP CONSTRAINT "farcaster_sign_ins_return_path";--> statement-breakpoint
ALTER TABLE "farcaster_sign_ins" ALTER COLUMN "return_path" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "farcaster_sign_ins" ADD COLUMN "purpose" text DEFAULT 'claim' NOT NULL;--> statement-breakpoint
ALTER TABLE "farcaster_sign_ins" ADD COLUMN "user_id" text;--> statement-breakpoint
ALTER TABLE "farcaster_identities" ADD CONSTRAINT "farcaster_identities_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "farcaster_identities_active_fid" ON "farcaster_identities" USING btree ("fid") WHERE "farcaster_identities"."unlinked_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "farcaster_identities_active_user" ON "farcaster_identities" USING btree ("user_id") WHERE "farcaster_identities"."unlinked_at" is null;--> statement-breakpoint
ALTER TABLE "farcaster_sign_ins" ADD CONSTRAINT "farcaster_sign_ins_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "farcaster_sign_ins" ADD CONSTRAINT "farcaster_sign_ins_purpose_known" CHECK ("farcaster_sign_ins"."purpose" in ('claim', 'link'));--> statement-breakpoint
ALTER TABLE "farcaster_sign_ins" ADD CONSTRAINT "farcaster_sign_ins_purpose_shape" CHECK (("farcaster_sign_ins"."purpose" = 'claim' and "farcaster_sign_ins"."user_id" is null and "farcaster_sign_ins"."return_path" is not null) or ("farcaster_sign_ins"."purpose" = 'link' and "farcaster_sign_ins"."user_id" is not null and "farcaster_sign_ins"."return_path" is null));--> statement-breakpoint
ALTER TABLE "farcaster_sign_ins" ADD CONSTRAINT "farcaster_sign_ins_return_path" CHECK (return_path is null or return_path ~ '^/claim(/[A-Za-z0-9_-]{43})?$');