import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { describe } from "vitest";
import { createPool } from "./client";
import * as schema from "./schema";

/**
 * Database tests run against a real Postgres. TEST_DATABASE_URL points at a server where the role can
 * create databases; each suite gets its own fresh database, migrated from scratch and dropped afterwards.
 * Without the URL the suites are skipped locally, but REQUIRE_DB_TESTS=1 (set in CI) turns that into a failure.
 */
const adminUrl = process.env.TEST_DATABASE_URL;

if (!adminUrl && process.env.REQUIRE_DB_TESTS === "1") {
  throw new Error("REQUIRE_DB_TESTS=1 but TEST_DATABASE_URL is not set");
}

export const describeDb = adminUrl ? describe : describe.skip;

export const MIGRATIONS_FOLDER = fileURLToPath(new URL("../../drizzle", import.meta.url));

export async function freshDatabase(poolSize = 4) {
  if (!adminUrl) throw new Error("TEST_DATABASE_URL is not set");
  const name = `dots_test_${randomBytes(6).toString("hex")}`;
  const admin = createPool(adminUrl, 1);
  // Migrations include Supabase-style RLS policies (TO authenticated, auth.uid()); stub the role
  // and the function on local Postgres so the same SQL applies cleanly.
  await admin.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF; END $$`);
  await admin.query(`CREATE DATABASE ${name}`);

  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const pool = createPool(url.toString(), poolSize);
  await pool.query(`CREATE SCHEMA IF NOT EXISTS auth; CREATE OR REPLACE FUNCTION auth.uid() RETURNS text LANGUAGE sql STABLE AS $$ SELECT current_setting('request.jwt.claim.sub', true) $$`);
  const db = drizzle(pool, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });

  return {
    db,
    pool,
    url: url.toString(),
    async drop() {
      await pool.end();
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await admin.end();
    },
  };
}

export { pgCode } from "./errors";
