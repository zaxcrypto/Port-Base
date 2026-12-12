// Registers the Fazer bot's slash commands with Discord. Run it once, and again whenever they change:
//   DISCORD_APPLICATION_ID=... DISCORD_BOT_TOKEN=... pnpm discord:commands
// or, against Railway's variables: railway run -s dots-web pnpm --filter @dots-pay/web discord:commands
//
// Registering replaces the application's global commands with exactly these. It prints the command names
// Discord answers with, never the token.

const appId = process.env.DISCORD_APPLICATION_ID;
const token = process.env.DISCORD_BOT_TOKEN;
if (!appId || !/^[0-9]{17,20}$/.test(appId) || !token) {
  console.error("Set DISCORD_APPLICATION_ID and DISCORD_BOT_TOKEN first");
  process.exit(1);
}

const commands = [
  {
    name: "pay",
    type: 1,
    description: "Pay someone USDC with Fazer. You confirm it on the Fazer site.",
    options: [
      { type: 6, name: "to", description: "Who to pay", required: true },
      { type: 10, name: "amount", description: "How much USDC", required: true, min_value: 0.000001 },
    ],
    // Installable in a server and on a person's own account, and usable in servers, DMs with the bot and group DMs.
    integration_types: [0, 1],
    contexts: [0, 1, 2],
  },
];

const res = await fetch(`https://discord.com/api/v10/applications/${appId}/commands`, {
  method: "PUT",
  headers: { authorization: `Bot ${token}`, "content-type": "application/json" },
  body: JSON.stringify(commands),
});
if (!res.ok) {
  console.error(`Discord refused the commands: HTTP ${res.status}`);
  process.exit(1);
}
const registered = await res.json();
console.log(`Registered: ${registered.map((c) => `/${c.name}`).join(", ")}`);
