ALTER TABLE "chat_settings" ADD COLUMN "new_chats_from" text DEFAULT 'everyone' NOT NULL;--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "bio" text;--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "discoverable" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "chat_settings" ADD CONSTRAINT "chat_settings_new_chats_from_known" CHECK ("chat_settings"."new_chats_from" in ('everyone', 'nobody'));--> statement-breakpoint
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_bio_max_length" CHECK (char_length("profiles"."bio") <= 120);