// Local development data: one user with default settings and a linked X account. Usage: pnpm db:seed
// Safe to re-run. Wallets are not seeded: they come from Circle on first sign-in (issue #4).
import pg from "pg";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}
if (process.env.NODE_ENV === "production") {
  console.error("Refusing to seed a production database");
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: url, max: 1 });
const client = await pool.connect();
try {
  await client.query("begin");
  await client.query(
    `insert into users (id, name, email, email_verified) values ('usr_seed_dev', 'Dev User', 'dev@example.com', true)
     on conflict (id) do nothing`,
  );
  // Team decisions (#9): passkey above 10 USDC, claim by X reply off. The 500 USDC daily limit is still a placeholder.
  await client.query(
    `insert into settings (user_id, daily_limit_units, passkey_threshold_units, reply_claim_enabled)
     values ('usr_seed_dev', 500000000, 10000000, false) on conflict (user_id) do nothing`,
  );
  await client.query(
    `insert into identities (user_id, platform, account_id, username) values ('usr_seed_dev', 'x', '1449000000000000000', 'devuser')
     on conflict do nothing`,
  );
  await client.query("commit");
  console.log("Seeded usr_seed_dev (dev@example.com, X @devuser)");
} catch (error) {
  await client.query("rollback");
  throw error;
} finally {
  client.release();
  await pool.end();
}
