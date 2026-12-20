// Sets the backend's secrets on a Railway service without ever printing one. Run it in a terminal:
//   node apps/web/scripts/railway-setup.mjs -p <project id> -e <environment> -s <service>
//
// It can be run again: a variable that is already set is kept, and an empty answer skips a question.
// 1. Generates BETTER_AUTH_SECRET, CLAIM_LINK_SECRET and CRON_SECRET.
// 2. Reads CLAIM_SIGNER_PRIVATE_KEY from a Foundry keystore (dots-claim-signer unless --claim-signer-account
//    says otherwise) and sets it only if it is the escrow's claim signer on chain.
// 3. Circle: registers a new entity secret (its recovery file goes to ~/.dots-pay/circle), then creates the
//    wallet set and the relayer's ARC-TESTNET SCA wallet.
// 4. Asks for the Google and X OAuth credentials, the X bearer token, the GitHub OAuth app and lookup
//    token, the Discord application and bot, the Telegram bot and login, the X app's OAuth 1.0a keys for the
//    Fazer bot on X (all optional for now) and an optional alert webhook. A Telegram webhook secret is
//    generated alongside the bot's token.
// Values travel to Railway on stdin, with --skip-deploys: redeploy the service afterwards.
import { execFileSync, execSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  initiateDeveloperControlledWalletsClient,
  registerEntitySecretCiphertext,
} from "@circle-fin/developer-controlled-wallets";
import { createPublicClient, http, parseAbi } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { arcTestnet } from "viem/chains";

const { values: opts } = parseArgs({
  options: {
    project: { type: "string", short: "p" },
    environment: { type: "string", short: "e" },
    service: { type: "string", short: "s" },
    "claim-signer-account": { type: "string", default: "dots-claim-signer" },
  },
});
for (const name of ["project", "environment", "service", "claim-signer-account"]) {
  if (!/^[\w.-]+$/.test(opts[name] ?? "")) {
    console.error(`--${name} is required. Usage: node apps/web/scripts/railway-setup.mjs -p <project id> -e <environment> -s <service>`);
    process.exit(1);
  }
}
if (!process.stdin.isTTY) {
  console.error("Run this in a terminal: it asks for secrets without showing them.");
  process.exit(1);
}

// Every word of the command is fixed or checked above, so one command line is safe. Values only go on stdin.
const target = `-p ${opts.project} -e ${opts.environment} -s ${opts.service}`;
function railway(command, input) {
  return execSync(`railway ${command} ${target}`, { input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
}

const vars = JSON.parse(railway("variable list --json"));
const has = (name) => Boolean(vars[name]);

function setVariable(name, value) {
  railway(`variable set ${name} --stdin --skip-deploys --json`, value);
  vars[name] = value;
  console.log(`  ${name} set`);
}

/** Reads one line from the terminal; a hidden answer is never echoed. */
function ask(question, { hidden = false } = {}) {
  const { stdin, stdout } = process;
  stdout.write(question);
  stdin.setRawMode(true);
  stdin.setEncoding("utf8");
  stdin.resume();
  return new Promise((resolve) => {
    let value = "";
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") {
          stdin.off("data", onData);
          stdin.setRawMode(false);
          stdin.pause();
          stdout.write(hidden && value ? "(hidden)\n" : "\n");
          resolve(value.trim());
          return;
        }
        if (ch === "\u0003") {
          stdin.setRawMode(false);
          stdout.write("\n");
          process.exit(130);
        }
        if (ch === "\u007f" || ch === "\b") {
          if (value) {
            value = value.slice(0, -1);
            if (!hidden) stdout.write("\b \b");
          }
        } else if (ch >= " ") {
          value += ch;
          if (!hidden) stdout.write(ch);
        }
      }
    };
    stdin.on("data", onData);
  });
}

async function askFor(name, label, { hidden = false } = {}) {
  if (has(name)) return console.log(`  ${name} is already set, kept`);
  const value = await ask(`  ${label} (Enter to skip): `, { hidden });
  if (value) setVariable(name, value);
  else console.log(`  ${name} skipped`);
}

function castPath() {
  const bin = join(process.env.FOUNDRY_BIN ?? join(homedir(), ".foundry", "bin"), process.platform === "win32" ? "cast.exe" : "cast");
  return existsSync(bin) ? bin : "cast";
}

async function setClaimSigner() {
  const escrow = vars.ESCROW_ADDRESS;
  if (!escrow) return console.log("  skipped: set ESCROW_ADDRESS first");
  const chain = createPublicClient({ chain: arcTestnet, transport: http(vars.ARC_RPC_URL || "https://rpc.testnet.arc.io") });
  const expected = await chain.readContract({
    address: escrow,
    abi: parseAbi(["function claimSigner() view returns (address)"]),
    functionName: "claimSigner",
  });
  const account = opts["claim-signer-account"];
  console.log(`  The escrow's claim signer is ${expected}. Type the password of the "${account}" keystore.`);
  // cast asks for the password on the terminal itself; only its answer, which holds the key, is captured.
  const out = execFileSync(castPath(), ["wallet", "decrypt-keystore", account], { encoding: "utf8", stdio: ["inherit", "pipe", "inherit"] });
  const key = out.match(/0x[0-9a-fA-F]{64}/)?.[0];
  if (!key) return console.log("  skipped: cast didn't return a private key");
  const address = privateKeyToAccount(key).address;
  if (address.toLowerCase() !== expected.toLowerCase()) {
    return console.log(`  skipped: that keystore holds ${address}, which isn't the escrow's claim signer`);
  }
  setVariable("CLAIM_SIGNER_PRIVATE_KEY", key);
}

async function setUpCircle() {
  let apiKey = vars.CIRCLE_API_KEY;
  if (!apiKey) {
    apiKey = await ask("  Circle API key, from console.circle.com > API & Client Keys (Enter to skip): ", { hidden: true });
    if (!apiKey) return console.log("  Circle skipped");
  }
  let entitySecret = vars.CIRCLE_ENTITY_SECRET;
  if (!entitySecret) {
    entitySecret = randomBytes(32).toString("hex");
    const dir = join(homedir(), ".dots-pay", "circle");
    mkdirSync(dir, { recursive: true });
    // Registering also checks the API key, so nothing is saved for a key Circle refuses.
    await registerEntitySecretCiphertext({ apiKey, entitySecret, recoveryFileDownloadPath: dir });
    setVariable("CIRCLE_ENTITY_SECRET", entitySecret);
    console.log(`  Registered a new entity secret. Its recovery file is in ${dir}: keep it private and backed up.`);
  }
  if (!has("CIRCLE_API_KEY")) setVariable("CIRCLE_API_KEY", apiKey);

  const circle = initiateDeveloperControlledWalletsClient({ apiKey, entitySecret });
  let walletSetId = vars.CIRCLE_WALLET_SET_ID;
  if (!walletSetId) {
    walletSetId = (await circle.createWalletSet({ name: "Fazer" })).data?.walletSet?.id;
    if (!walletSetId) throw new Error("Circle didn't return a wallet set");
    setVariable("CIRCLE_WALLET_SET_ID", walletSetId);
  }
  if (!has("RELAYER_WALLET_ID")) {
    const created = await circle.createWallets({
      walletSetId,
      blockchains: ["ARC-TESTNET"],
      accountType: "SCA",
      count: 1,
      metadata: [{ name: "Fazer relayer", refId: "dots-relayer" }],
    });
    const wallet = created.data?.wallets?.[0];
    if (!wallet) throw new Error("Circle didn't return the relayer wallet");
    setVariable("RELAYER_WALLET_ID", wallet.id);
    console.log(`  The relayer wallet is ${wallet.address} on ARC-TESTNET`);
  }
}

console.log(`Setting up ${opts.service} (${opts.environment}). Nothing typed here is shown or logged.\n`);

console.log("1. Generated secrets");
for (const name of ["BETTER_AUTH_SECRET", "CLAIM_LINK_SECRET", "CRON_SECRET"]) {
  if (has(name)) console.log(`  ${name} is already set, kept`);
  else setVariable(name, randomBytes(32).toString("base64url"));
}

console.log("2. Claim signer");
if (has("CLAIM_SIGNER_PRIVATE_KEY")) console.log("  CLAIM_SIGNER_PRIVATE_KEY is already set, kept");
else await setClaimSigner();

console.log("3. Circle");
if (["CIRCLE_API_KEY", "CIRCLE_ENTITY_SECRET", "CIRCLE_WALLET_SET_ID", "RELAYER_WALLET_ID"].every(has)) console.log("  already set, kept");
else await setUpCircle();

console.log("4. Google sign-in");
await askFor("GOOGLE_CLIENT_ID", "Google OAuth client ID");
await askFor("GOOGLE_CLIENT_SECRET", "Google OAuth client secret", { hidden: true });

console.log("5. X");
await askFor("X_CLIENT_ID", "X OAuth 2.0 client ID");
await askFor("X_CLIENT_SECRET", "X OAuth 2.0 client secret", { hidden: true });
await askFor("X_BEARER_TOKEN", "X app bearer token", { hidden: true });

console.log("6. GitHub (optional until GitHub recipients go live)");
await askFor("GITHUB_CLIENT_ID", "GitHub OAuth app client ID");
await askFor("GITHUB_CLIENT_SECRET", "GitHub OAuth app client secret", { hidden: true });
await askFor("GITHUB_TOKEN", "GitHub token for lookups, with no scopes", { hidden: true });

console.log("7. Discord (optional until Discord recipients go live)");
await askFor("DISCORD_APPLICATION_ID", "Discord application ID");
await askFor("DISCORD_PUBLIC_KEY", "Discord application public key");
await askFor("DISCORD_CLIENT_SECRET", "Discord OAuth2 client secret", { hidden: true });
await askFor("DISCORD_BOT_TOKEN", "Discord bot token", { hidden: true });

console.log("8. Telegram (optional until Telegram recipients go live)");
await askFor("TELEGRAM_BOT_TOKEN", "Telegram bot token, from @BotFather", { hidden: true });
await askFor("TELEGRAM_BOT_USERNAME", "Telegram bot username, without @");
if (has("TELEGRAM_BOT_TOKEN") && !has("TELEGRAM_WEBHOOK_SECRET")) setVariable("TELEGRAM_WEBHOOK_SECRET", randomBytes(32).toString("base64url"));
await askFor("TELEGRAM_CLIENT_ID", "Telegram login client ID (@BotFather > Login Widget)");
await askFor("TELEGRAM_CLIENT_SECRET", "Telegram login client secret", { hidden: true });

console.log("9. The Fazer bot on X, for pay from X replies (optional)");
console.log("  The X app's OAuth 1.0a keys (developer console > the app > Keys and tokens > Consumer Key).");
console.log("  Then run scripts/x-bot-connect.mjs to sign the bot's account in.");
await askFor("X_CONSUMER_KEY", "X app consumer key");
await askFor("X_CONSUMER_SECRET", "X app consumer secret", { hidden: true });

console.log("10. Alerts (optional)");
await askFor("ALERT_WEBHOOK_URL", "Slack or Discord webhook URL", { hidden: true });

const required = [
  "DATABASE_URL", "BETTER_AUTH_URL", "BETTER_AUTH_SECRET", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET",
  "CIRCLE_API_KEY", "CIRCLE_ENTITY_SECRET", "CIRCLE_WALLET_SET_ID", "RELAYER_WALLET_ID",
  "ESCROW_ADDRESS", "ESCROW_DEPLOY_BLOCK", "CLAIM_SIGNER_PRIVATE_KEY", "CLAIM_LINK_SECRET",
  "X_CLIENT_ID", "X_CLIENT_SECRET", "X_REDIRECT_URI", "X_BEARER_TOKEN", "CRON_SECRET", "ARC_RPC_URL",
];
const missing = required.filter((name) => !has(name));
console.log(missing.length ? `\nStill missing: ${missing.join(", ")}. Run this again once you have them.` : "\nEverything is set.");
if (has("FAZER_API_MOCKS") || has("DOTS_API_MOCKS")) console.log("FAZER_API_MOCKS/DOTS_API_MOCKS is set: delete it, mocks refuse to run in production.");
console.log("Nothing was deployed: redeploy the service to use the new values.");
