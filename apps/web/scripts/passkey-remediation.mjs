// Domain cutover: passkeys are bound to the old domain's RP ID, so they stop working on the new
// domain. A user whose only approval is a passkey can never set an approval password again -
// setting a first password there needs a passkey's approval (approvals.ts). Deleting their
// passkey rows re-opens the "first password after a fresh Google sign-in" path, after which a
// password approval grants a new passkey on the new domain.
//
//   node --env-file=.env.local scripts/passkey-remediation.mjs            dry-run: list the at-risk users
//   node --env-file=.env.local scripts/passkey-remediation.mjs --for <user-id|email> --yes
//   node --env-file=.env.local scripts/passkey-remediation.mjs --all --yes
//
// Run the dry-run BEFORE the cutover to warn users; run --for/--all after it for anyone stuck.
import pg from "pg";

const args = process.argv.slice(2);
const forIndex = args.indexOf("--for");
const target = forIndex >= 0 ? args[forIndex + 1] : null;
const all = args.includes("--all");
const yes = args.includes("--yes");
if ((all && target) || (forIndex >= 0 && !target)) {
  console.error("Use either --for <user-id|email> or --all");
  process.exit(1);
}

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}
const pool = new pg.Pool({ connectionString: url, max: 1 });

// Users with at least one passkey and no approval password: locked out of approvals the moment
// the RP ID changes, until their passkey rows are removed.
const AT_RISK = `SELECT u.id, u.email, count(p.id) AS passkeys
  FROM users u
  JOIN passkeys p ON p.user_id = u.id
  LEFT JOIN approval_passwords ap ON ap.user_id = u.id
  WHERE ap.user_id IS NULL
  GROUP BY u.id, u.email
  ORDER BY u.email`;

try {
  if (!all && !target) {
    const { rows } = await pool.query(AT_RISK);
    if (rows.length === 0) {
      console.log("No at-risk users: everyone with a passkey also has an approval password.");
    } else {
      console.log(`${rows.length} user(s) whose only approval is a passkey - locked out after the domain change:`);
      for (const row of rows) console.log(`  ${row.email} (${row.id}) - ${row.passkeys} passkey(s)`);
      console.log("\nAsk them to set an approval password before the cutover, or re-run with --for/--all after it.");
    }
    const { rows: [{ n }] } = await pool.query("SELECT count(DISTINCT user_id) AS n FROM passkeys");
    console.log(`${n} user(s) hold passkeys in total.`);
    process.exit(0);
  }

  if (!yes) {
    console.error("Refusing to delete passkey rows without --yes (this cannot be undone).");
    process.exit(1);
  }

  const where = all ? "u.id IN (" + AT_RISK.replace(/^SELECT .* FROM/i, "SELECT u.id FROM") + ")" : "u.id = $1 OR u.email = $1";
  const params = all ? [] : [target];
  const { rows: victims } = await pool.query(
    `SELECT u.id, u.email FROM users u JOIN passkeys p ON p.user_id = u.id WHERE ${where} GROUP BY u.id, u.email`,
    params,
  );
  if (victims.length === 0) {
    console.log(all ? "No at-risk users; nothing to do." : `No user with passkeys matches ${target}.`);
    process.exit(0);
  }
  const ids = victims.map((v) => v.id);
  const { rowCount } = await pool.query("DELETE FROM passkeys WHERE user_id = ANY($1)", [ids]);
  console.log(`Deleted ${rowCount} passkey row(s):`);
  for (const v of victims) console.log(`  ${v.email} (${v.id})`);
  console.log("They can now: sign in with Google → set an approval password (sign-in must be under a day old) → re-register a passkey.");
} finally {
  await pool.end();
}
