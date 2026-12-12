-- Enforce Fazer ID (profiles.username) immutability at the PostgreSQL layer so no
-- API bug, auth upsert, or webhook can ever overwrite or clear a claimed Fazer ID.
CREATE OR REPLACE FUNCTION "prevent_profile_username_change"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD."username" IS NOT NULL AND NEW."username" IS DISTINCT FROM OLD."username" THEN
    RAISE EXCEPTION 'Fazer ID (profiles.username) is permanent and cannot be changed'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "profiles_username_immutable_trigger" ON "profiles";--> statement-breakpoint
CREATE TRIGGER "profiles_username_immutable_trigger"
BEFORE UPDATE ON "profiles"
FOR EACH ROW
EXECUTE FUNCTION "prevent_profile_username_change"();
