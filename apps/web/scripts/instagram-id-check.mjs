// The check #104 needs before Instagram is built: whether Meta gives one account the same ID through
// Business Discovery (how Fazer would turn a username into the ID a payment goes to) and through
// Instagram Login (how that account's owner would prove it to claim). The escrow key is built from that
// ID, so if the two differ, Instagram stops there.
//
// From a Meta developer app (development mode is enough), you need two tokens:
// 1. A Facebook User access token from someone with a role on the Facebook Page linked to Fazer's own
//    Instagram professional account, with instagram_basic, instagram_manage_insights,
//    pages_read_engagement and pages_show_list. The Graph API Explorer can make one.
// 2. An Instagram User access token for a test creator or business account (not Fazer's own), from the
//    app's Instagram Login with instagram_business_basic: App Dashboard > Instagram > API setup with
//    Instagram login > Generate token.
//
// Run it in a terminal: pnpm --filter @dots-pay/web instagram:id-check
// Both tokens are asked for without being shown, go only to Meta, and are never printed.

const VERSION = process.env.META_GRAPH_VERSION ?? "v23.0";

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

/** A Graph API GET with the token in a header, never in the URL. Stops with Meta's own error message. */
async function graph(host, path, token) {
  const res = await fetch(`https://${host}/${VERSION}/${path}`, { headers: { authorization: `Bearer ${token}` } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.error) {
    console.error(`\n${host} refused ${path.split("?")[0]}: ${body.error?.message ?? `HTTP ${res.status}`}`);
    process.exit(2);
  }
  return body;
}

if (!process.stdin.isTTY) {
  console.error("Run this in a terminal: it asks for two tokens without showing them.");
  process.exit(1);
}

console.log("Checks that Business Discovery and Instagram Login give one account the same ID (#104).\n");

const facebook = await ask("1. Facebook User access token (for the Page with Fazer's Instagram account): ", { hidden: true });
const pages = await graph("graph.facebook.com", "me/accounts?fields=name,instagram_business_account{id,username}", facebook);
const linked = (pages.data ?? []).filter((page) => page.instagram_business_account?.id);
if (!linked.length) {
  console.error("None of this user's Facebook Pages has an Instagram professional account linked.");
  process.exit(2);
}
let dots = linked[0].instagram_business_account;
if (linked.length > 1) {
  linked.forEach((page, i) => console.log(`   ${i + 1}. @${page.instagram_business_account.username} (Page "${page.name}")`));
  const pick = Number(await ask("   Which one is Fazer's own account? Number: "));
  dots = linked[pick - 1]?.instagram_business_account ?? dots;
}
console.log(`   Business Discovery runs as @${dots.username}.`);

const instagram = await ask("2. Instagram User access token for a test creator or business account: ", { hidden: true });
const me = await graph("graph.instagram.com", "me?fields=id,user_id,username,account_type", instagram);
console.log(`   Instagram Login signed in @${me.username} (${me.account_type ?? "account type not given"}).`);

const found = await graph("graph.facebook.com", `${dots.id}?fields=business_discovery.username(${encodeURIComponent(me.username)}){id,username,name}`, facebook);
const discovered = found.business_discovery;
if (!discovered?.id) {
  console.error(`\nBusiness Discovery didn't find @${me.username}. Is it a professional account, and not age-gated?`);
  process.exit(2);
}

console.log(`
@${me.username}
  Business Discovery id:          ${discovered.id}
  Instagram Login user_id:        ${me.user_id ?? "(not returned)"}
  Instagram Login id (app-scoped): ${me.id}
`);
if (me.user_id === discovered.id) {
  console.log("Same ID: Instagram can go ahead on #104, keyed by this ID.");
} else {
  console.log("Different IDs: per #104, Instagram stops here. Post these three IDs on the issue.");
  process.exit(1);
}
