import { createPublicKey, verify } from "node:crypto";
import { z } from "zod";
import type { AccountLookup, AccountProfile } from "./account-lookup";
import { normalizeAmount } from "./amount";
import type { OAuthIdentity, OAuthProvider } from "./oauth";
import { HANDLE_PATTERNS, SHOWN_HANDLE_PATTERNS } from "./platforms";

/**
 * Discord (#101). Discord can't look anyone up by username, so a payment goes to a Discord user ID, which
 * the Fazer bot's `/pay @someone 10` fills in: a mention in a slash command hands the bot that person's
 * ID. The bot only answers the sender, privately, with a link to the Fazer site; the payment is confirmed
 * there, with the sender's limits and approval, and no money moves inside Discord. The name and photo the
 * sender sees are read from Discord by that ID, never from the link. Recipients prove the account by
 * signing in with Discord (the `identify` scope only), and Fazer revokes the token straight after.
 */

const API = "https://discord.com/api/v10";
const OAUTH = "https://discord.com/api/oauth2";
/** Discord's epoch: a user ID's top bits count milliseconds since 2015, so every ID says when the account was made. */
const DISCORD_EPOCH_MS = 1_420_070_400_000n;

/** When the Discord account with this ID was made. */
export function discordAccountCreatedAt(id: string): Date {
  return new Date(Number((BigInt(id) >> 22n) + DISCORD_EPOCH_MS));
}

const discordAppSchema = z.object({
  // The Discord application (discord.com/developers/applications): its ID, and its OAuth2 client secret.
  DISCORD_APPLICATION_ID: z.string().regex(/^[0-9]{17,20}$/, "expected the application's numeric ID"),
  DISCORD_CLIENT_SECRET: z.string().min(1),
});
export type DiscordAppEnv = z.infer<typeof discordAppSchema>;

/** The Discord application's sign-in settings, parsed on use so the build needs none of them. */
export function discordAppEnv(env: Record<string, string | undefined> = process.env): DiscordAppEnv {
  return discordAppSchema.parse(env);
}

/** The bot's token, for reading a user by ID. */
export function discordBotToken(env: Record<string, string | undefined> = process.env): string {
  return z.string().min(1, "DISCORD_BOT_TOKEN must be set").parse(env.DISCORD_BOT_TOKEN);
}

/** The application's public key (General Information), which signs every interaction Discord sends. */
export function discordPublicKey(env: Record<string, string | undefined> = process.env): string {
  return z.string().regex(/^[0-9a-f]{64}$/i, "DISCORD_PUBLIC_KEY must be the application's 64-character hex key").parse(env.DISCORD_PUBLIC_KEY);
}

interface DiscordUser {
  id?: unknown;
  username?: unknown;
  global_name?: unknown;
  avatar?: unknown;
  bot?: unknown;
}

/**
 * What Fazer shows for a Discord user: their username, or for an account still on a legacy name (any
 * characters, beside a #1234 discriminator), their ID. Their display name is only shown as a name.
 */
function profileOf(user: DiscordUser | null): AccountProfile | null {
  if (!user || typeof user.id !== "string" || !HANDLE_PATTERNS.discord.test(user.id) || typeof user.username !== "string" || !user.username) return null;
  const handle = SHOWN_HANDLE_PATTERNS.discord.test(user.username) ? user.username : user.id;
  const name = typeof user.global_name === "string" && user.global_name.trim() ? user.global_name.trim().slice(0, 64) : user.username;
  const avatar = typeof user.avatar === "string" && /^(a_)?[0-9a-f]{32}$/.test(user.avatar) ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=256` : null;
  return { handle, userId: user.id, name, avatarUrl: avatar, accountCreatedAt: discordAccountCreatedAt(user.id).toISOString() };
}

/** A Discord user by ID, with the bot's token. Bots can't sign in to claim, so they can't be paid. */
export async function lookupDiscordUser(id: string, p: { botToken: string; fetchImpl?: typeof fetch }): Promise<AccountLookup> {
  if (!HANDLE_PATTERNS.discord.test(id)) return { ok: false, reason: "not_found" };
  let res: Response;
  try {
    res = await (p.fetchImpl ?? fetch)(`${API}/users/${id}`, { signal: AbortSignal.timeout(10_000), headers: { authorization: `Bot ${p.botToken}` } });
  } catch {
    return { ok: false, reason: "unavailable" };
  }
  if (res.status === 404) return { ok: false, reason: "not_found" };
  if (!res.ok) return { ok: false, reason: "unavailable" };
  const user = (await res.json().catch(() => null)) as DiscordUser | null;
  if (user?.bot === true) return { ok: false, reason: "not_found" };
  const profile = profileOf(user);
  if (!profile || profile.userId !== id) return { ok: false, reason: "unavailable" };
  return { ok: true, user: profile };
}

/** Lookup with a short cache for the send screen's preview. The send route passes `fresh: true`; failures are never cached. */
export function createDiscordLookup(p: { botToken: () => string; fetchImpl?: typeof fetch; ttlMs?: number; now?: () => number }) {
  const ttl = p.ttlMs ?? 60_000;
  const now = p.now ?? Date.now;
  const cache = new Map<string, { at: number; user: AccountProfile }>();

  return async function lookup(id: string, opts: { fresh?: boolean } = {}): Promise<AccountLookup> {
    const hit = cache.get(id);
    if (!opts.fresh && hit && now() - hit.at < ttl) return { ok: true, user: hit.user };
    const result = await lookupDiscordUser(id, { botToken: p.botToken(), fetchImpl: p.fetchImpl });
    if (result.ok) {
      cache.set(id, { at: now(), user: result.user });
      if (cache.size > 5_000) cache.delete(cache.keys().next().value!);
    }
    return result;
  };
}

/**
 * Signing in with Discord, for oauth.ts: Discord's consent screen for the `identify` scope, with state and
 * an S256 challenge, then the user behind the code it sends back.
 */
export function discordOAuthProvider(p: { env: DiscordAppEnv; redirectUri: string; fetchImpl?: typeof fetch }): OAuthProvider {
  const fetchImpl = p.fetchImpl ?? fetch;
  const basic = `Basic ${Buffer.from(`${p.env.DISCORD_APPLICATION_ID}:${p.env.DISCORD_CLIENT_SECRET}`).toString("base64")}`;
  const form = { authorization: basic, "content-type": "application/x-www-form-urlencoded" };
  return {
    authorizeUrl({ state, challenge }) {
      const query = new URLSearchParams({
        response_type: "code",
        client_id: p.env.DISCORD_APPLICATION_ID,
        scope: "identify",
        state,
        redirect_uri: p.redirectUri,
        code_challenge: challenge,
        code_challenge_method: "S256",
        prompt: "consent",
      });
      return `https://discord.com/oauth2/authorize?${query}`;
    },
    async exchange({ code, verifier }): Promise<OAuthIdentity> {
      const tokenRes = await fetchImpl(`${OAUTH}/token`, {
    signal: AbortSignal.timeout(10_000),
        method: "POST",
        headers: form,
        body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: p.redirectUri, code_verifier: verifier }),
      });
      if (!tokenRes.ok) throw new Error(`Discord token exchange failed: HTTP ${tokenRes.status}`);
      const { access_token: token } = (await tokenRes.json().catch(() => ({}))) as { access_token?: unknown };
      if (typeof token !== "string" || !token) throw new Error("Discord token exchange returned no access token");

      try {
        const meRes = await fetchImpl(`${API}/users/@me`, { signal: AbortSignal.timeout(10_000), headers: { authorization: `Bearer ${token}` } });
        if (!meRes.ok) throw new Error(`Discord /users/@me failed: HTTP ${meRes.status}`);
        const profile = profileOf((await meRes.json().catch(() => null)) as DiscordUser | null);
        if (!profile) throw new Error("Discord /users/@me returned an incomplete profile");
        return { id: profile.userId, username: profile.handle, accountCreatedAt: discordAccountCreatedAt(profile.userId) };
      } finally {
        // Fazer keeps no Discord tokens: this one has done its job. Best effort; it can only read the profile anyway.
        await fetchImpl(`${OAUTH}/token/revoke`, {
    signal: AbortSignal.timeout(10_000),
          method: "POST",
          headers: form,
          body: new URLSearchParams({ token, token_type_hint: "access_token" }),
        }).catch(() => undefined);
      }
    },
  };
}

/** Ed25519 public keys in SPKI form are this prefix and the 32 raw bytes. */
const ED25519_SPKI = Buffer.from("302a300506032b6570032100", "hex");
/** Older than this and a signed interaction is refused, so a recorded one can't be replayed later. */
const INTERACTION_MAX_AGE_S = 300;

/**
 * Whether a request really comes from Discord: an Ed25519 signature, by the application's public key, of
 * the timestamp and the raw body together, from the last five minutes.
 */
export function verifyDiscordRequest(p: {
  publicKey: string;
  signature: string | null;
  timestamp: string | null;
  body: string;
  now?: Date;
}): boolean {
  if (!p.signature || !/^[0-9a-f]{128}$/i.test(p.signature) || !p.timestamp || !/^[0-9]{1,12}$/.test(p.timestamp)) return false;
  const age = (p.now ?? new Date()).getTime() / 1000 - Number(p.timestamp);
  if (Math.abs(age) > INTERACTION_MAX_AGE_S) return false;
  try {
    const key = createPublicKey({ key: Buffer.concat([ED25519_SPKI, Buffer.from(p.publicKey, "hex")]), format: "der", type: "spki" });
    return verify(null, Buffer.from(p.timestamp + p.body), key, Buffer.from(p.signature, "hex"));
  } catch {
    return false;
  }
}

interface Interaction {
  type?: unknown;
  data?: {
    name?: unknown;
    options?: { name?: unknown; value?: unknown }[];
    resolved?: { users?: Record<string, { bot?: unknown } | undefined> };
  };
  member?: { user?: { id?: unknown } };
  user?: { id?: unknown };
}

/** A private reply, seen only by whoever used the command, that mentions nobody. */
const privately = (content: string, components?: unknown[]) => ({
  type: 4,
  data: { flags: 64, content, allowed_mentions: { parse: [] }, ...(components ? { components } : {}) },
});

/**
 * The bot's answer to an interaction Discord has signed: PONG to a PING, and for `/pay @someone amount`, a
 * private link to the Fazer site filled in with that person's ID and the amount. It moves no money and
 * carries no secret: the site checks everything again, and the sender confirms there.
 */
export function answerInteraction(interaction: Interaction, site: string): unknown {
  if (interaction.type === 1) return { type: 1 };
  if (interaction.type !== 2 || interaction.data?.name !== "pay") return privately("Fazer only knows /pay.");

  const option = (name: string) => interaction.data?.options?.find((o) => o.name === name)?.value;
  const to = option("to");
  const amount = normalizeAmount(String(option("amount") ?? ""));
  const sender = interaction.member?.user?.id ?? interaction.user?.id;

  if (typeof to !== "string" || !HANDLE_PATTERNS.discord.test(to)) return privately("Pick who to pay: /pay @someone 10.");
  if (interaction.data?.resolved?.users?.[to]?.bot === true) return privately("Bots can't claim a payment, so Fazer can't pay one.");
  if (to === sender) return privately("You can't pay yourself.");
  if (!amount) return privately("That isn't an amount Fazer can send: up to 6 decimal places, more than 0.");

  const link = new URL("/send", site);
  link.search = new URLSearchParams({ platform: "discord", to, amount }).toString();
  return privately(`Pay <@${to}> ${amount} USDC with Fazer. You confirm it on the site, with your limits and your passkey or password.`, [
    { type: 1, components: [{ type: 2, style: 5, label: "Pay with Fazer", url: link.toString() }] },
  ]);
}
