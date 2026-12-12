-- Backfill claim_code on escrow payments made before codes existed, picking a free 7-digit code per row.
DO $$
DECLARE
  r RECORD;
  i INT;
BEGIN
  FOR r IN SELECT id FROM "payments" WHERE route = 'escrow' AND claim_code IS NULL
  LOOP
    FOR i IN 1..20 LOOP
      BEGIN
        UPDATE "payments"
        SET claim_code = floor(random() * 9000000 + 1000000)::int::text
        WHERE id = r.id;
        EXIT;
      EXCEPTION WHEN unique_violation THEN
        CONTINUE;
      END;
    END LOOP;
  END LOOP;
END $$;
