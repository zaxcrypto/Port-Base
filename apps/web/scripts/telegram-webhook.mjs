// Points the Fazer bot at this site and gives it its /pay command. Run it once the site is deployed with
// the Telegram variables, and again if the site's address or the webhook secret changes:
//   railway run -s dots-web pnpm --filter @dots-pay/web telegram:webhook
// It reads TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET and BETTER_AUTH_URL (the site), and prints what
// Telegram answers, never the token or the secret.

const token = process.env.TELEGRAM_BOT_TOKEN;
const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
const site = process.env.BETTER_AUTH_URL;
if (!token || !secret || !site?.startsWith("https://")) {
  console.error("Set TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET and an https BETTER_AUTH_URL first");
  process.exit(1);
}

async function call(method, body) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const answer = await res.json().catch(() => ({}));
  if (!answer.ok) {
    console.error(`Telegram refused ${method}: ${answer.description ?? `HTTP ${res.status}`}`);
    process.exit(1);
  }
  console.log(`${method}: done`);
}

// Subscribe to messages and inline button callbacks; drop stale updates accumulated while down.
await call("setWebhook", {
  url: new URL("/api/webhooks/telegram", site).toString(),
  secret_token: secret,
  allowed_updates: ["message", "callback_query"],
  drop_pending_updates: true,
});
await call("setChatMenuButton", {
  menu_button: { type: "web_app", text: "Open Fazer", web_app: { url: site } },
});
await call("setMyCommands", {
  commands: [
    { command: "send", description: "Open Send in the Mini App - /send <id|@username|0x> [amount]" },
    { command: "pay", description: "Alias of /send - open the Send sheet in the Mini App" },
    { command: "claim", description: "Claim pending USDC in DM: /claim lists yours, /claim <code> claims one" },
    { command: "balance", description: "Check your Fazer USDC balance, Telegram limit, and Arc quota" },
    { command: "history", description: "View your last 5 Telegram sends and claims" },
    { command: "link", description: "Connect your Telegram account to Fazer" },
    { command: "getuserid", description: "Get your own or a friend's Telegram User ID" },
    { command: "help", description: "Show available Fazer Bot commands" },
  ],
});
