ALTER TABLE "chat_key_backups" ADD COLUMN IF NOT EXISTS "kdf_version" integer DEFAULT 1 NOT NULL;
