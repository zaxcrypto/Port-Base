// Signs the Fazer bot's X account in to the X app and saves its OAuth 1.0a token on Railway, for pay from X
// replies (#117). First set the app's permissions to "Read and write" in the X developer console, and its
// consumer key and secret with railway-setup.mjs (step 9). Then, in a terminal:
//   node apps/web/scripts/x-bot-connect.mjs -p <project id> -e <environment> -s <service>
// It prints X's sign-in link: open it while signed in to X as the bot, approve, and type the PIN X shows.
// The token goes to Railway on stdin with --skip-deploys and is never printed: redeploy the service after.
import { execSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { oauth1Header } from "../src/lib/x-oauth1.ts";

const { values: opts } = parseArgs({
  options: {
    project: { type: "string", short: "p" },
    environment: { type: "string", short: "e" },
    service: { type: "string", short: "s" },
  },
});
for (const name of ["project", "environment", "service"]) {
  if (!/^[\w.-]+$/.test(opts[name] ?? "")) {
    console.error(`--${name} is required. Usage: node apps/web/scripts/x-bot-connect.mjs -p <project id> -e <environment> -s <service>`);
    process.exit(1);
  }
}

// Every word of the command is fixed or checked above, so one command line is safe. Values only go on stdin.
const target = `-p ${opts.project} -e ${opts.environment} -s ${opts.service}`;
const railway = (command, input) => execSync(`railway ${command} ${target}`, { input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });

const vars = JSON.parse(railway("variable list --json"));
if (!vars.X_CONSUMER_KEY || !vars.X_CONSUMER_SECRET) {
  console.error("Set X_CONSUMER_KEY and X_CONSUMER_SECRET first (railway-setup.mjs, step 9).");
  process.exit(1);
}

/** A signed OAuth 1.0a token request; X answers in form encoding. */
async function tokenRequest(url, token, tokenSecret, extraOauth) {
  const credentials = { consumerKey: vars.X_CONSUMER_KEY, consumerSecret: vars.X_CONSUMER_SECRET, token, tokenSecret };
  const res = await fetch(url, { method: "POST", headers: { authorization: oauth1Header({ method: "POST", url, credentials, extraOauth }) } });
  const text = await res.text();
  if (!res.ok) {
    console.error(`X refused ${new URL(url).pathname}: HTTP ${res.status}`);
    process.exit(1);
  }
  return new URLSearchParams(text);
}

const request = await tokenRequest("https://api.x.com/oauth/request_token", "", "", { oauth_callback: "oob" });
const requestToken = request.get("oauth_token");
if (!requestToken || request.get("oauth_callback_confirmed") !== "true") {
  console.error("X didn't start the sign-in.");
  process.exit(1);
}

console.log("Open this link while signed in to X as the Fazer bot, and approve:");
console.log(`  https://api.x.com/oauth/authorize?oauth_token=${encodeURIComponent(requestToken)}`);
const prompt = createInterface({ input: process.stdin, output: process.stdout });
const pin = (await prompt.question("Then type the PIN X shows: ")).trim();
prompt.close();
if (!/^\d{4,10}$/.test(pin)) {
  console.error("That isn't the PIN X shows.");
  process.exit(1);
}

const access = await tokenRequest("https://api.x.com/oauth/access_token", requestToken, request.get("oauth_token_secret") ?? "", { oauth_verifier: pin });
const token = access.get("oauth_token");
const tokenSecret = access.get("oauth_token_secret");
const userId = access.get("user_id");
const username = access.get("screen_name");
if (!token || !tokenSecret || !/^\d{1,19}$/.test(userId ?? "") || !/^[A-Za-z0-9_]{1,15}$/.test(username ?? "")) {
  console.error("X didn't return a complete token.");
  process.exit(1);
}

for (const [name, value] of [
  ["X_BOT_ACCESS_TOKEN", token],
  ["X_BOT_ACCESS_TOKEN_SECRET", tokenSecret],
  ["X_BOT_USER_ID", userId],
  ["X_BOT_USERNAME", username],
]) {
  railway(`variable set ${name} --stdin --skip-deploys --json`, value);
  console.log(`  ${name} set`);
}
console.log(`Connected @${username} (${userId}). Redeploy the service to use it.`);
