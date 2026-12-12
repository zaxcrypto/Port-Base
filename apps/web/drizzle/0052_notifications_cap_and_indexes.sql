CREATE INDEX IF NOT EXISTS "notifications_user_created_desc" ON "notifications" USING btree ("user_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "notifications_user_type_created_desc" ON "notifications" USING btree ("user_id","type","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
DELETE FROM "notifications"
WHERE "id" IN (
  SELECT "id" FROM (
    SELECT "id",
           ROW_NUMBER() OVER (PARTITION BY "user_id" ORDER BY "created_at" DESC, "id" DESC) AS rn
    FROM "notifications"
  ) ranked
  WHERE rn > 100
);--> statement-breakpoint
CREATE OR REPLACE FUNCTION prune_user_notifications_cap()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  DELETE FROM "notifications"
  WHERE "id" IN (
    SELECT "id"
    FROM "notifications"
    WHERE "user_id" = NEW."user_id"
    ORDER BY "created_at" DESC, "id" DESC
    OFFSET 100
  );
  RETURN NULL;
END;
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS notifications_cap_100_trigger ON "notifications";--> statement-breakpoint
CREATE TRIGGER notifications_cap_100_trigger
AFTER INSERT ON "notifications"
FOR EACH ROW
EXECUTE FUNCTION prune_user_notifications_cap();