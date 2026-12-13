import { createHash, createHmac, createPublicKey, timingSafeEqual, verify, type JsonWebKey } from "node:crypto";
import { z } from "zod";
import type { Database } from "@/db/client";
import { verifications } from "@/db/schema";
import type { AccountLookup, AccountProfile } from "./account-lookup";
import { normalizeAmount } from "./amount";
import type { OAuthIdentity, OAuthProvider } from "./oauth";
import { SHOWN_HANDLE_PATTERNS } from "./platforms";

/**
 * Telegram (#103). The Bot API learns a person's ID only from something they do, so payments start from
 * the Fazer bot: in a group, the sender replies to the recipient's message with `/pay 10`, and the bot
 * sends the sender, privately, a link to the Fazer site filled in with that person's user ID and the
 * amount. The payment is confirmed there, with the sender's limits and approval; no money moves inside
 * Telegram. The name the sender sees is read from Telegram by that ID, never from the link; for someone
 * the bot hasn't met who linked their account to Fazer, from that link (platform-services.ts). Recipients
 * prove the account by logging in with Telegram (OpenID Connect), whose signed ID token carries the same ID.
 *
 * The bot token is in every Bot API URL, so none of them is ever logged or shown, and Telegram's photo
 * links (which carry it too) aren't used.
 */

const BOT_API = "https://api.telegram.org";
const OIDC = "https://oauth.telegram.org";

/** Telegram's own service account, which posts what linked channels send to their discussion groups. */
const TELEGRAM_SERVICE_ID = 777000;

const botSchema = z.object({
  // From @BotFather: the bot's token, and its username, for links to it and for commands sent to it by name (/pay@DotsPayBot).
  TELEGRAM_BOT_TOKEN: z.string().regex(/^[0-9]{5,16}:[A-Za-z0-9_-]{30,}$/, "TELEGRAM_BOT_TOKEN must be the token @BotFather gave"),
  TELEGRAM_BOT_USERNAME: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{3,31}$/, "TELEGRAM_BOT_USERNAME must be the bot's username, without @"),
  // Sent by Telegram with every update (X-Telegram-Bot-Api-Secret-Token); scripts/telegram-webhook.mjs registers it.
  TELEGRAM_WEBHOOK_SECRET: z.string().regex(/^[A-Za-z0-9_-]{32,256}$/, "TELEGRAM_WEBHOOK_SECRET must be 32 to 256 letters, digits, _ or -"),
});
export type TelegramBotEnv = z.infer<typeof botSchema>;

/** The bot's settings, for its webhook, parsed on use so the build needs none of them. */
export function telegramBotEnv(env: Record<string, string | undefined> = process.env): TelegramBotEnv {
  return botSchema.parse(env);
}

/** The bot's token alone, for reading a user by ID. */
export function telegramBotToken(env: Record<string, string | undefined> = process.env): string {
  return botSchema.shape.TELEGRAM_BOT_TOKEN.parse(env.TELEGRAM_BOT_TOKEN);
}

/** The bot's username, for telling a sender where someone can start it, or null where the bot isn't set up. */
export function telegramBotUsername(env: Record<string, string | undefined> = process.env): string | null {
  const parsed = botSchema.shape.TELEGRAM_BOT_USERNAME.safeParse(env.TELEGRAM_BOT_USERNAME);
  return parsed.success ? parsed.data : null;
}

const loginSchema = z.object({
  // @BotFather > the bot > Login Widget: the client ID (the bot's ID) and secret for logging in with Telegram.
  TELEGRAM_CLIENT_ID: z.string().regex(/^[0-9]{5,16}$/, "TELEGRAM_CLIENT_ID must be the bot's numeric client ID"),
  TELEGRAM_CLIENT_SECRET: z.string().min(1),
});
export type TelegramLoginEnv = z.infer<typeof loginSchema>;

/** Log in with Telegram's settings, parsed on use. */
export function telegramLoginEnv(env: Record<string, string | undefined> = process.env): TelegramLoginEnv {
  return loginSchema.parse(env);
}

const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");

/** A real Telegram user ID (a positive number of at most 52 bits; groups and channels are negative). */
export const TELEGRAM_USER_ID_PATTERN = /^[1-9][0-9]{0,15}$/;

/** A Telegram username without the @: a letter, then letters, digits or _, 4 to 32 in all. */
export const TELEGRAM_USERNAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{3,31}$/;

/** A Telegram username as typed (@name, any case), normalized for matching, or null if it isn't one. */
export function normalizeTelegramUsername(raw: string): string | null {
  const u = raw.trim().replace(/^@/, "").toLowerCase();
  return TELEGRAM_USERNAME_PATTERN.test(u) ? u : null;
}

const RESERVED_BASE = 1n << 62n;

/**
 * A pseudo account ID for a payment bound to an unlinked @username: a deterministic 19-digit number in
 * [2^62, 2^63), disjoint from real Telegram IDs and small enough for recipientKey's uint64. The escrow
 * can't be claimed by the username alone, claiming needs a fresh Telegram sign-in proving the same
 * (current) username, which resolves back to this ID.
 */
export function telegramUsernameAccountId(username: string): string {
  const u = normalizeTelegramUsername(username);
  if (!u) throw new Error(`invalid Telegram username: ${username}`);
  const digest = createHash("sha256").update(`fazer:telegram-username:v1:${u}`).digest();
  let n = 0n;
  for (let i = 0; i < 8; i++) n = (n << 8n) | BigInt(digest[i]);
  return (RESERVED_BASE + (n & (RESERVED_BASE - 1n))).toString();
}

/** Whether an account ID is a username pseudo ID (in [2^62, 2^63)), never a real Telegram user ID. */
export function isTelegramUsernameAccountId(id: string): boolean {
  if (!/^[0-9]{19}$/.test(id)) return false;
  const n = BigInt(id);
  return n >= RESERVED_BASE && n < (1n << 63n);
}

/**
 * The verified Telegram username behind a login identity (OAuth `identity.username` is the username
 * where the account has one, and the numeric ID where it doesn't), or null when it's just the ID or
 * not a valid username.
 */
export function verifiedTelegramUsername(identityUsername: string, accountId: string): string | null {
  if (identityUsername === accountId) return null;
  return normalizeTelegramUsername(identityUsername);
}

/** A Telegram user's ID as Fazer writes it, or null for anything that isn't a user's (a group's is negative). */
function userId(value: unknown): string | null {
  const id = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : typeof value === "string" ? value : "";
  return TELEGRAM_USER_ID_PATTERN.test(id) ? id : null;
}

/** How Fazer shows a Telegram account: by username where it has one, and by ID where it doesn't. */
function shownHandle(username: unknown, id: string): string {
  return typeof username === "string" && SHOWN_HANDLE_PATTERNS.telegram.test(username) ? username : id;
}

interface TelegramChat {
  id?: unknown;
  type?: unknown;
  first_name?: unknown;
  last_name?: unknown;
  username?: unknown;
}

/** A Telegram user by ID, with the bot's token. Telegram answers for people the bot has seen: in a group with it, or in a chat with it. */
export async function lookupTelegramUser(id: string, p: { botToken: string; fetchImpl?: typeof fetch }): Promise<AccountLookup> {
  if (!TELEGRAM_USER_ID_PATTERN.test(id)) return { ok: false, reason: "not_found" };
  let res: Response;
  try {
    res = await (p.fetchImpl ?? fetch)(`${BOT_API}/bot${p.botToken}/getChat`, {
    signal: AbortSignal.timeout(10_000),
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: id }),
    });
  } catch {
    return { ok: false, reason: "unavailable" };
  }
  // Someone who blocked the bot is a real user Telegram still can't show us.
  if (res.status === 403) return { ok: false, reason: "not_found", unseen: true };
  if (res.status === 400) {
    // "chat not found" = the bot hasn't met this user; any other 400 is a malformed request.
    const body = (await res.json().catch(() => null)) as { description?: unknown } | null;
    const unseen = typeof body?.description === "string" && /chat not found/i.test(body.description);
    return unseen ? { ok: false, reason: "not_found", unseen: true } : { ok: false, reason: "not_found" };
  }
  const body = (await res.json().catch(() => null)) as { ok?: unknown; result?: TelegramChat } | null;
  if (!res.ok || body?.ok !== true || !body.result) return { ok: false, reason: "unavailable" };
  const chat = body.result;
  if (chat.type !== "private") return { ok: false, reason: "not_found" };
  if (userId(chat.id) !== id) return { ok: false, reason: "unavailable" };
  const handle = shownHandle(chat.username, id);
  const name = [text(chat.first_name, 64), text(chat.last_name, 64)].filter(Boolean).join(" ").slice(0, 64) || handle;
  // Telegram says nothing of an account's age, and its photo links carry the bot token.
  const user: AccountProfile = { handle, userId: id, name, avatarUrl: null };
  return { ok: true, user };
}

/** Lookup with a short cache for the send screen's preview. The send route passes `fresh: true`; failures are never cached. */
export function createTelegramLookup(p: { botToken: () => string; fetchImpl?: typeof fetch; ttlMs?: number; now?: () => number }) {
  const ttl = p.ttlMs ?? 60_000;
  const now = p.now ?? Date.now;
  const cache = new Map<string, { at: number; user: AccountProfile }>();

  return async function lookup(id: string, opts: { fresh?: boolean } = {}): Promise<AccountLookup> {
    const hit = cache.get(id);
    if (!opts.fresh && hit && now() - hit.at < ttl) return { ok: true, user: hit.user };
    const result = await lookupTelegramUser(id, { botToken: p.botToken(), fetchImpl: p.fetchImpl });
    if (result.ok) {
      cache.set(id, { at: now(), user: result.user });
      if (cache.size > 5_000) cache.delete(cache.keys().next().value!);
    }
    return result;
  };
}

type Jwk = JsonWebKey & { kid?: string };

/** Telegram's ID token signing keys, read fresh for each log-in so a rotated key is always known. */
export async function telegramSigningKeys(fetchImpl: typeof fetch = fetch): Promise<Jwk[]> {
  const res = await fetchImpl(`${OIDC}/.well-known/jwks.json`, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`Telegram's signing keys: HTTP ${res.status}`);
  const body = (await res.json().catch(() => null)) as { keys?: unknown } | null;
  if (!Array.isArray(body?.keys)) throw new Error("Telegram's signing keys are missing");
  return body.keys as Jwk[];
}

/** Clock difference allowed between Telegram and this server, in seconds. */
const CLOCK_SKEW_S = 60;

/**
 * The claims of an ID token Telegram signed for this client: an RS256 or ES256 signature by one of
 * Telegram's published keys, issued by oauth.telegram.org for `audience`, and not expired. Throws otherwise.
 */
export function verifyTelegramIdToken(token: string, p: { audience: string; keys: Jwk[]; now?: Date }): Record<string, unknown> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("not a signed token");
  const [head, body, signature] = parts;
  const header = JSON.parse(Buffer.from(head, "base64url").toString("utf8")) as { alg?: unknown; kid?: unknown };
  const jwk = p.keys.find((k) => k.kid === header.kid);
  if (!jwk || typeof header.kid !== "string") throw new Error("signed by a key Telegram doesn't publish");

  const key = createPublicKey({ key: jwk, format: "jwk" });
  const data = Buffer.from(`${head}.${body}`);
  const sig = Buffer.from(signature, "base64url");
  let valid: boolean;
  if (header.alg === "RS256" && key.asymmetricKeyType === "rsa") valid = verify("sha256", data, key, sig);
  else if (header.alg === "ES256" && key.asymmetricKeyType === "ec") valid = verify("sha256", data, { key, dsaEncoding: "ieee-p1363" }, sig);
  else throw new Error("signed with an algorithm Fazer doesn't take");
  if (!valid) throw new Error("bad signature");

  const claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Record<string, unknown>;
  const nowS = (p.now ?? new Date()).getTime() / 1000;
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== OIDC) throw new Error("not issued by Telegram");
  if (!audience.includes(p.audience)) throw new Error("issued for another client");
  if (typeof claims.exp !== "number" || claims.exp < nowS - CLOCK_SKEW_S) throw new Error("expired");
  if (typeof claims.iat === "number" && claims.iat > nowS + CLOCK_SKEW_S) throw new Error("issued in the future");
  return claims;
}

/**
 * Logging in with Telegram, for oauth.ts: Telegram's OpenID Connect consent screen for `openid profile`
 * (no phone number, and no permission to message them), with state and an S256 challenge. The ID token
 * it returns is checked in full, and its `id` is the user ID payments go to.
 */
export function telegramOAuthProvider(p: {
  env: TelegramLoginEnv;
  redirectUri: string;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}): OAuthProvider {
  const fetchImpl = p.fetchImpl ?? fetch;
  const basic = `Basic ${Buffer.from(`${p.env.TELEGRAM_CLIENT_ID}:${p.env.TELEGRAM_CLIENT_SECRET}`).toString("base64")}`;
  return {
    authorizeUrl({ state, challenge }) {
      const query = new URLSearchParams({
        client_id: p.env.TELEGRAM_CLIENT_ID,
        redirect_uri: p.redirectUri,
        response_type: "code",
        scope: "openid profile",
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
      });
      return `${OIDC}/auth?${query}`;
    },
    async exchange({ code, verifier }): Promise<OAuthIdentity> {
      const res = await fetchImpl(`${OIDC}/token`, {
    signal: AbortSignal.timeout(10_000),
        method: "POST",
        headers: { authorization: basic, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: p.redirectUri,
          client_id: p.env.TELEGRAM_CLIENT_ID,
          code_verifier: verifier,
        }),
      });
      if (!res.ok) throw new Error(`Telegram token exchange failed: HTTP ${res.status}`);
      const { id_token: idToken } = (await res.json().catch(() => ({}))) as { id_token?: unknown };
      if (typeof idToken !== "string") throw new Error("Telegram returned no ID token");

      const claims = verifyTelegramIdToken(idToken, { audience: p.env.TELEGRAM_CLIENT_ID, keys: await telegramSigningKeys(fetchImpl), now: p.now?.() });
      const id = userId(claims.id);
      if (!id) throw new Error("Telegram's ID token has no user ID");
      // Telegram says nothing of the account's age; claims skip that check for Telegram (platforms.ts).
      return { id, username: shownHandle(claims.preferred_username, id) };
    },
  };
}

/** Maximum age of a Telegram Login Widget `auth_date` signature (10 minutes). */
const WIDGET_AUTH_MAX_AGE_S = 10 * 60;

/**
 * Verifies a Telegram Login Widget `tgAuthResult` (base64 JSON) using the official HMAC-SHA256
 * specification: `secret_key = SHA256(bot_token)`, `HMAC-SHA256(data_check_string, secret_key) === hash`.
 * Rejects stale `auth_date`, missing/invalid numeric `id`, or mismatched HMAC.
 */
export function verifyTelegramWidgetAuth(
  tgAuthResult: string,
  p: { botToken: string; now?: Date },
): OAuthIdentity & { authDate: number } {
  let raw: unknown;
  try {
    const normalized = tgAuthResult.replace(/-/g, "+").replace(/_/g, "/");
    const json = Buffer.from(normalized, "base64").toString("utf8");
    raw = JSON.parse(json);
  } catch {
    throw new Error("Invalid Telegram auth payload");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Invalid Telegram auth payload");
  }
  const fields = raw as Record<string, unknown>;
  const receivedHash = typeof fields.hash === "string" ? fields.hash.toLowerCase() : "";
  if (!/^[0-9a-f]{64}$/.test(receivedHash)) {
    throw new Error("Missing or malformed Telegram auth hash");
  }

  const dataCheckString = Object.keys(fields)
    .filter((k) => k !== "hash" && fields[k] !== undefined && fields[k] !== null)
    .sort()
    .map((k) => `${k}=${String(fields[k])}`)
    .join("\n");

  const secretKey = createHash("sha256").update(p.botToken).digest();
  const expectedHex = createHmac("sha256", secretKey).update(dataCheckString).digest("hex");
  const gotBuf = Buffer.from(receivedHash, "hex");
  const wantBuf = Buffer.from(expectedHex, "hex");
  if (gotBuf.length !== wantBuf.length || !timingSafeEqual(gotBuf, wantBuf)) {
    throw new Error("Invalid Telegram auth signature");
  }

  const authDate = Number(fields.auth_date);
  const nowS = (p.now ?? new Date()).getTime() / 1000;
  if (!Number.isFinite(authDate) || authDate < nowS - WIDGET_AUTH_MAX_AGE_S || authDate > nowS + CLOCK_SKEW_S) {
    throw new Error("Telegram auth signature expired");
  }

  const id = userId(fields.id);
  if (!id) throw new Error("Telegram auth payload has no valid user ID");
  return { id, username: shownHandle(fields.username, id), authDate };
}

/** SHA-256 of the exact `tgAuthResult` bearer string: the key its single-use consumption is stored under. */
export function telegramWidgetProofDigest(tgAuthResult: string): string {
  return createHash("sha256").update(tgAuthResult).digest("hex");
}

/**
 * Burns a Telegram Login Widget proof so it can never be presented again: unlike the OIDC code
 * exchange, the widget's HMAC payload is a bearer proof valid for its whole 10-minute window, and
 * it rides the callback URL - browser history, referers and logs all see it. The proof's digest is
 * the row's primary key, so two racing presentations of the same proof can never both win; the row
 * dies with the proof itself at `auth_date + 10 minutes` and the usual pruning sweeps it later.
 */
export async function consumeTelegramWidgetProof(
  db: Database,
  p: { digest: string; expiresAt: Date },
): Promise<boolean> {
  const rows = await db
    .insert(verifications)
    .values({
      id: `tgwap:${p.digest}`,
      identifier: "telegram-widget-proof",
      value: "1",
      expiresAt: p.expiresAt,
    })
    .onConflictDoNothing()
    .returning({ id: verifications.id });
  return rows.length > 0;
}

/**
 * Standard Telegram Login Widget auth provider for oauth.ts: redirects to
 * `https://oauth.telegram.org/auth?bot_id=...&origin=...&request_access=write&return_to=...`,
 * works directly with `@BotFather`'s verified domain and `TELEGRAM_BOT_TOKEN` (HMAC-SHA256),
 * and binds to the server-side `state` + `HttpOnly` flow cookie via `/telegram/callback`.
 * `consumeProof` is mandatory wiring, not an option: without it the HMAC payload stays a replayable
 * bearer credential for its whole 10-minute window.
 */
export function telegramWidgetOAuthProvider(p: {
  botToken: string;
  site: string;
  now?: () => Date;
  consumeProof: (digest: string, expiresAt: Date) => Promise<boolean>;
}): OAuthProvider {
  const botId = botIdFromToken(p.botToken);
  if (!botId) throw new Error("TELEGRAM_BOT_TOKEN must start with the bot's numeric ID");
  const origin = new URL(p.site).origin;
  return {
    authorizeUrl({ state }) {
      const returnTo = new URL("/telegram/callback", origin);
      returnTo.searchParams.set("state", state);
      const query = new URLSearchParams({
        bot_id: botId,
        origin,
        request_access: "write",
        return_to: returnTo.toString(),
      });
      return `${OIDC}/auth?${query}`;
    },
    async exchange({ code }): Promise<OAuthIdentity> {
      const identity = verifyTelegramWidgetAuth(code, { botToken: p.botToken, now: p.now?.() });
      // The signature is valid, so this exact payload is burned before it may prove anything:
      // first presenter wins, every replay - even one racing in parallel - fails the exchange.
      const burned = await p.consumeProof(
        telegramWidgetProofDigest(code),
        new Date((identity.authDate + WIDGET_AUTH_MAX_AGE_S) * 1000),
      );
      if (!burned) throw new Error("Telegram auth proof was already used");
      return identity;
    },
  };
}

/** Maximum age of a Mini App `initData` `auth_date` signature (10 minutes): it is a replayable bearer proof. */
const INIT_DATA_MAX_AGE_S = 10 * 60;

/**
 * Verifies a Telegram Mini App `initData` query string using the official HMAC-SHA256 specification:
 * `secret_key = HMAC-SHA256(key="WebAppData", msg=bot_token)` and
 * `HMAC-SHA256(data_check_string, secret_key) === hash`, where the data-check string is every field
 * but `hash`, sorted by key as `key=value` lines. Returns the Telegram user the data proves
 * (numeric ID, never the username). Throws on a missing/malformed hash, a mismatched signature, a
 * stale `auth_date` (older than 10 minutes or in the future), or a `user` field with no valid numeric ID.
 */
export function verifyTelegramInitData(initData: string, p: { botToken: string; now?: Date }): OAuthIdentity {
  const params = new URLSearchParams(initData);
  const receivedHash = (params.get("hash") ?? "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(receivedHash)) {
    throw new Error("Missing or malformed Telegram init data hash");
  }
  const pairs: [string, string][] = [];
  for (const [key, value] of params.entries()) if (key !== "hash") pairs.push([key, value]);
  const dataCheckString = pairs
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

  const secretKey = createHmac("sha256", "WebAppData").update(p.botToken).digest();
  const expectedHex = createHmac("sha256", secretKey).update(dataCheckString).digest("hex");
  const gotBuf = Buffer.from(receivedHash, "hex");
  const wantBuf = Buffer.from(expectedHex, "hex");
  if (gotBuf.length !== wantBuf.length || !timingSafeEqual(gotBuf, wantBuf)) {
    throw new Error("Invalid Telegram init data signature");
  }

  const authDate = Number(params.get("auth_date"));
  const nowS = (p.now ?? new Date()).getTime() / 1000;
  if (!Number.isFinite(authDate) || authDate < nowS - INIT_DATA_MAX_AGE_S || authDate > nowS + CLOCK_SKEW_S) {
    throw new Error("Telegram init data expired");
  }

  const rawUser = params.get("user");
  if (!rawUser) throw new Error("Telegram init data has no user");
  let fields: unknown;
  try {
    fields = JSON.parse(rawUser);
  } catch {
    throw new Error("Telegram init data user is malformed");
  }
  const user = fields && typeof fields === "object" && !Array.isArray(fields) ? (fields as Record<string, unknown>) : {};
  const id = userId(user.id);
  if (!id) throw new Error("Telegram init data has no valid user ID");
  return { id, username: shownHandle(user.username, id) };
}

/**
 * HMAC-verified Mini App launch timestamp (auth_date, ms) or null when the data does not verify.
 * Unlike miniAppTelegramUserId this is not an authentication proof, so the 10-minute replay window
 * does not apply: a launch that happened 30 minutes ago is still cryptographic proof of that launch
 * time, which is exactly what App Lock launch-invalidation needs. Only future-skew is rejected.
 */
export function verifyTmaLaunchMs(initData: unknown, p: { botToken?: string; now?: Date } = {}): number | null {
  if (typeof initData !== 'string' || initData.length === 0 || initData.length > 8192) return null;
  try {
    const botToken = p.botToken ?? telegramBotToken();
    const params = new URLSearchParams(initData);
    const receivedHash = (params.get('hash') ?? '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(receivedHash)) return null;
    const pairs: [string, string][] = [];
    for (const [key, value] of params.entries()) if (key !== 'hash') pairs.push([key, value]);
    const dataCheckString = pairs
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, value]) => key + '=' + value)
      .join('\n');
    const secretKey = createHmac('sha256', 'WebAppData').update(botToken).digest();
    const expectedHex = createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
    const gotBuf = Buffer.from(receivedHash, 'hex');
    const wantBuf = Buffer.from(expectedHex, 'hex');
    if (gotBuf.length !== wantBuf.length || !timingSafeEqual(gotBuf, wantBuf)) return null;
    const authDate = Number(params.get('auth_date'));
    const nowS = (p.now ?? new Date()).getTime() / 1000;
    if (!Number.isFinite(authDate) || authDate <= 0 || authDate > nowS + CLOCK_SKEW_S) return null;
    return authDate * 1000;
  } catch {
    return null;
  }
}

/**
 * The Telegram user ID that request-supplied Mini App init data proves, or null when it is missing,
 * oversized or doesn't verify (bad signature, older than an hour, no user). A missing bot token throws,
 * so callers fail closed.
 */
export function miniAppTelegramUserId(initData: unknown, p: { botToken?: string; now?: Date } = {}): string | null {
  if (typeof initData !== "string" || initData.length === 0 || initData.length > 8192) return null;
  const botToken = p.botToken ?? telegramBotToken();
  try {
    return verifyTelegramInitData(initData, { botToken, now: p.now }).id;
  } catch {
    return null;
  }
}

/** Whether an update really comes from Telegram: it carries the secret the webhook was registered with. */
export function verifyTelegramRequest(secret: string, header: string | null): boolean {
  if (!header) return false;
  const got = Buffer.from(header);
  const want = Buffer.from(secret);
  return got.length === want.length && timingSafeEqual(got, want);
}

export interface TelegramUser {
  id?: unknown;
  is_bot?: unknown;
  first_name?: unknown;
  last_name?: unknown;
  username?: unknown;
}

export interface TelegramMessage {
  message_id?: unknown;
  date?: unknown;
  /** Present on photo messages, lets callbacks pick caption edits over text edits. */
  photo?: unknown;
  chat?: { id?: unknown; type?: unknown };
  from?: TelegramUser;
  sender_chat?: unknown;
  forward_from?: TelegramUser;
  forward_origin?: { type?: unknown; sender_user?: TelegramUser };
  /** Native user-picker answer (Bot API `UsersShared`), arrives when a `request_users` keyboard button is used. */
  users_shared?: {
    request_id?: unknown;
    users?: { user_id?: unknown; first_name?: unknown; last_name?: unknown; username?: unknown; photo?: unknown }[];
  };
  text?: unknown;
  entities?: { type?: unknown; offset?: unknown; length?: unknown }[];
  reply_to_message?: TelegramMessage & { forum_topic_created?: unknown };
}

export interface TelegramCallbackQuery {
  id?: unknown;
  from?: TelegramUser;
  message?: TelegramMessage;
  data?: unknown;
}

export interface TelegramUpdate {
  update_id?: unknown;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

export interface InlineButton {
  text: string;
  url?: string;
  callback_data?: string;
  /** Opens the Mini App at this HTTPS URL instead of following a link. */
  web_app?: { url: string };
}

interface Button {
  text: string;
  url: string;
}

/** What the bot does about an update: nothing, a reply where the command was sent, or a private message to the sender. */
export type TelegramAnswer =
  | { kind: "none" }
  | { kind: "reply"; chatId: number; messageId: number; text: string; button?: Button }
  | { kind: "private"; to: number; text: string; button: Button; otherwise: { chatId: number; messageId: number; text: string; button: Button } };

/**
 * The bot's answer to an update Telegram sent: for `/pay 10` sent as a reply in a group, a private
 * message to the sender with a link to the Fazer site, filled in with the ID of the person they replied to
 * and the amount. If the bot can't message the sender yet (they've never started it), it says so where
 * the command was sent, without the payment. Nothing here moves money or carries a secret.
 */
export function answerUpdate(update: TelegramUpdate, p: { site: string; botUsername: string }): TelegramAnswer {
  const message = update.message;
  if (!message || typeof message.text !== "string") return { kind: "none" };
  const command = message.entities?.[0];
  if (command?.type !== "bot_command" || command.offset !== 0 || typeof command.length !== "number") return { kind: "none" };
  const [name, addressedTo] = message.text.slice(1, command.length).split("@");
  if (addressedTo && addressedTo.toLowerCase() !== p.botUsername.toLowerCase()) return { kind: "none" };

  const chatId = message.chat?.id;
  const messageId = message.message_id;
  if (typeof chatId !== "number" || typeof messageId !== "number") return { kind: "none" };
  const reply = (text: string, button?: Button): TelegramAnswer => ({ kind: "reply", chatId, messageId, text, button });
  const inGroup = message.chat?.type === "group" || message.chat?.type === "supergroup";

  if (name === "start" || (name === "pay" && !inGroup)) {
    return reply("To pay someone, reply to their message with /pay and an amount, like /pay 10, in a group I'm in.");
  }
  if (name !== "pay") return { kind: "none" };

  // The amount is the first word after the command, so "/pay 10 for lunch" pays 10.
  const amount = normalizeAmount(message.text.slice(command.length).trim().split(/\s+/)[0] ?? "");
  if (!amount) return reply("Send /pay with an amount, like /pay 10, as a reply to the message of the person you're paying.");
  const target = message.reply_to_message;
  if (!target || target.forum_topic_created !== undefined) {
    return reply("Reply to the message of the person you're paying, with /pay 10.");
  }
  if (target.sender_chat !== undefined || !target.from) return reply("That message was sent as a group or channel, so there's no one to pay.");
  if (target.from.is_bot === true || target.from.id === TELEGRAM_SERVICE_ID) return reply("Bots can't claim a payment, so Fazer can't pay one.");
  if (message.sender_chat !== undefined || typeof message.from?.id !== "number") return reply("Send /pay as yourself, not as the group or a channel.");
  const to = userId(target.from.id);
  if (!to) return { kind: "none" };
  if (target.from.id === message.from.id) return reply("You can't pay yourself.");

  const link = new URL("/send", p.site);
  link.search = new URLSearchParams({ platform: "telegram", to, amount }).toString();
  const who = typeof target.from.username === "string" && target.from.username ? `@${target.from.username}` : text(target.from.first_name, 64) || "them";
  return {
    kind: "private",
    to: message.from.id,
    text: `Pay ${who} ${amount} USDC with Fazer. You confirm it on the site, with your limits and your passkey or password.`,
    button: { text: "Pay with Fazer", url: link.toString() },
    otherwise: {
      chatId,
      messageId,
      text: "I can't message you yet. Start a chat with me, then send /pay again.",
      button: { text: "Start a chat with Fazer", url: `https://t.me/${p.botUsername}?start=pay` },
    },
  };
}

/** Escapes a value that goes inside an HTML-parse-mode message (sender handles are user-controlled). */
export function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** A Bot API sendMessage body: plain text (names are never parsed as markup) with optional inline keyboard. */
export function sendMessageBody(
  chatId: number | string,
  text: string,
  opts: {
    replyTo?: number;
    button?: InlineButton;
    buttons?: InlineButton[][];
    parseMode?: "HTML";
    /** Reply-keyboard button opening Telegram's native user picker (`request_users`). */
    requestUsersPicker?: { text: string; requestId: number };
    /** Dismiss a reply keyboard a picker prompt left behind. */
    removeKeyboard?: boolean;
  } = {},
) {
  const inlineKeyboard = opts.buttons ?? (opts.button ? [[opts.button]] : undefined);
  const replyMarkup =
    inlineKeyboard && inlineKeyboard.length > 0
      ? { inline_keyboard: inlineKeyboard }
      : opts.requestUsersPicker
        ? {
            keyboard: [
              [
                {
                  text: opts.requestUsersPicker.text,
                  request_users: {
                    request_id: opts.requestUsersPicker.requestId,
                    user_is_bot: false,
                    max_quantity: 1,
                    request_name: true,
                    request_username: true,
                  },
                },
              ],
            ],
            resize_keyboard: true,
            one_time_keyboard: true,
          }
        : opts.removeKeyboard
          ? { remove_keyboard: true }
          : undefined;
  return {
    chat_id: chatId,
    text,
    link_preview_options: { is_disabled: true },
    ...(opts.parseMode ? { parse_mode: opts.parseMode } : {}),
    ...(opts.replyTo ? { reply_parameters: { message_id: opts.replyTo, allow_sending_without_reply: true } } : {}),
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
  };
}

/** A Bot API sendPhoto body: an image URL Telegram fetches, with caption and optional inline keyboard. */
export function sendPhotoBody(
  chatId: number | string,
  photoUrl: string,
  caption: string,
  opts: { button?: InlineButton; buttons?: InlineButton[][]; parseMode?: "HTML" } = {},
) {
  const inlineKeyboard = opts.buttons ?? (opts.button ? [[opts.button]] : undefined);
  return {
    chat_id: chatId,
    photo: photoUrl,
    caption,
    ...(opts.parseMode ? { parse_mode: opts.parseMode } : {}),
    ...(inlineKeyboard && inlineKeyboard.length > 0 ? { reply_markup: { inline_keyboard: inlineKeyboard } } : {}),
  };
}

/** Parses Telegram's `{ ok, result: { message_id } }` envelope so callers can edit the message later. */
async function sentResult(res: Response): Promise<{ sent: boolean; status: number; messageId?: number }> {
  if (!res.ok) return { sent: false, status: res.status };
  const json = (await res.json().catch(() => null)) as { result?: { message_id?: unknown } } | null;
  const messageId = typeof json?.result?.message_id === "number" ? json.result.message_id : undefined;
  return { sent: true, status: res.status, ...(messageId !== undefined ? { messageId } : {}) };
}

/** Sends a photo as the bot; the URL must be publicly reachable by Telegram. */
export async function telegramSendPhoto(botToken: string, body: ReturnType<typeof sendPhotoBody>, fetchImpl: typeof fetch = fetch) {
  try {
    const res = await fetchImpl(`${BOT_API}/bot${botToken}/sendPhoto`, {
    signal: AbortSignal.timeout(10_000),
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return sentResult(res);
  } catch {
    return { sent: false, status: 0 };
  }
}

/** Sends a message as the bot. Whether it went: Telegram refuses (403) to message someone who never started the bot. */
export async function telegramSendMessage(botToken: string, body: ReturnType<typeof sendMessageBody>, fetchImpl: typeof fetch = fetch) {
  try {
    const res = await fetchImpl(`${BOT_API}/bot${botToken}/sendMessage`, {
    signal: AbortSignal.timeout(10_000),
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return sentResult(res);
  } catch {
    return { sent: false, status: 0 };
  }
}

/**
 * A Bot API editMessageText body: rewrites a text message in place (used for single-message
 * navigation). `reply_markup` is always sent, an edit without one keeps the old keyboard, so an
 * explicit empty keyboard is what clears a step's buttons.
 */
export function editMessageBody(
  chatId: number | string,
  messageId: number,
  text: string,
  opts: { buttons?: InlineButton[][]; parseMode?: "HTML" } = {},
) {
  return {
    chat_id: chatId,
    message_id: messageId,
    text,
    link_preview_options: { is_disabled: true },
    ...(opts.parseMode ? { parse_mode: opts.parseMode } : {}),
    reply_markup: { inline_keyboard: opts.buttons ?? [] },
  };
}

/** A Bot API editMessageCaption body: rewrites a photo message's caption in place. */
export function editCaptionBody(
  chatId: number | string,
  messageId: number,
  caption: string,
  opts: { buttons?: InlineButton[][]; parseMode?: "HTML" } = {},
) {
  return {
    chat_id: chatId,
    message_id: messageId,
    caption,
    ...(opts.parseMode ? { parse_mode: opts.parseMode } : {}),
    reply_markup: { inline_keyboard: opts.buttons ?? [] },
  };
}

async function callBotMethod(
  botToken: string,
  method: string,
  body: Record<string, unknown>,
  fetchImpl: typeof fetch,
): Promise<{ sent: boolean; status: number }> {
  try {
    const res = await fetchImpl(`${BOT_API}/bot${botToken}/${method}`, {
    signal: AbortSignal.timeout(10_000),
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok) return { sent: true, status: res.status };
    // "message is not modified" means the message already shows exactly this, success, not a failure
    // worth posting a duplicate for.
    const description = ((await res.json().catch(() => null)) as { description?: unknown } | null)?.description;
    const unmodified =
      res.status === 400 && typeof description === "string" && /message is not modified/i.test(description);
    return { sent: unmodified, status: res.status };
  } catch {
    return { sent: false, status: 0 };
  }
}

/** Rewrites a text message in place; a 400 just means the content was already identical. */
export async function telegramEditMessageText(
  botToken: string,
  body: ReturnType<typeof editMessageBody>,
  fetchImpl: typeof fetch = fetch,
) {
  return callBotMethod(botToken, "editMessageText", body, fetchImpl);
}

/** Rewrites a photo message's caption in place (the /start card navigates this way). */
export async function telegramEditMessageCaption(
  botToken: string,
  body: ReturnType<typeof editCaptionBody>,
  fetchImpl: typeof fetch = fetch,
) {
  return callBotMethod(botToken, "editMessageCaption", body, fetchImpl);
}

/** Replaces (or drops, with `buttons: []`) the keyboard on an old message, e.g. a stale claim DM. */
export async function telegramEditMessageReplyMarkup(
  botToken: string,
  chatId: number | string,
  messageId: number,
  buttons: InlineButton[][],
  fetchImpl: typeof fetch = fetch,
) {
  return callBotMethod(
    botToken,
    "editMessageReplyMarkup",
    { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: buttons } },
    fetchImpl,
  );
}

/** Best-effort delete of a chat message (e.g. one carrying a claim password). Never throws. */
export async function telegramDeleteMessage(
  botToken: string,
  chatId: number | string,
  messageId: number,
  fetchImpl: typeof fetch = fetch,
) {
  try {
    const res = await fetchImpl(`${BOT_API}/bot${botToken}/deleteMessage`, {
    signal: AbortSignal.timeout(10_000),
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, message_id: messageId }),
    });
    return { deleted: res.ok, status: res.status };
  } catch {
    return { deleted: false, status: 0 };
  }
}

/** Acknowledges an inline keyboard button press so Telegram stops the loading spinner. */
export async function telegramAnswerCallbackQuery(
  botToken: string,
  callbackQueryId: string,
  opts: { text?: string; showAlert?: boolean } = {},
  fetchImpl: typeof fetch = fetch,
) {
  try {
    await fetchImpl(`${BOT_API}/bot${botToken}/answerCallbackQuery`, {
    signal: AbortSignal.timeout(10_000),
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        callback_query_id: callbackQueryId,
        ...(opts.text ? { text: opts.text } : {}),
        ...(opts.showAlert ? { show_alert: true } : {}),
      }),
    });
  } catch {
    // best-effort ack
  }
}

/** Extracts a valid Telegram command (e.g. "send", "pay", "claim") and its trailing args when addressed to this bot. */
export function parseTelegramCommand(
  message: TelegramMessage,
  botUsername: string,
): { command: string; args: string } | null {
  if (typeof message.text !== "string") return null;
  const trimmed = message.text.trim();
  const entity = message.entities?.[0];
  let rawCmd: string;
  let rest: string;
  if (entity?.type === "bot_command" && entity.offset === 0 && typeof entity.length === "number") {
    rawCmd = message.text.slice(1, entity.length);
    rest = message.text.slice(entity.length).trim();
  } else if (trimmed.startsWith("/")) {
    const space = trimmed.search(/\s/);
    rawCmd = space === -1 ? trimmed.slice(1) : trimmed.slice(1, space);
    rest = space === -1 ? "" : trimmed.slice(space).trim();
  } else {
    return null;
  }
  const [name, addressedTo] = rawCmd.split("@");
  if (!name) return null;
  if (addressedTo && addressedTo.toLowerCase() !== botUsername.toLowerCase()) return null;
  return { command: name.toLowerCase(), args: rest };
}

/** Parses `/send 10` or `/send 10 usdc` (also tolerates `$10`). Returns normalized USDC string or null. */
export function parseSendCommandAmount(args: string): string | null {
  const tokens = args.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return null;
  const raw = tokens[0].replace(/^\$/, "");
  const amount = normalizeAmount(raw);
  if (!amount) return null;
  if (tokens.length >= 2 && tokens[1].toLowerCase() !== "usdc" && tokens[1].toLowerCase() !== "usd") {
    // Allow trailing memos like "/send 10 for lunch" while rejecting other tickers like "eth" or "sol".
    const maybeTicker = tokens[1].toLowerCase();
    if (["eth", "sol", "btc", "eurc", "usdt"].includes(maybeTicker)) return null;
  }
  return amount;
}

/** Validated Telegram numeric user ID string (positive integer, 1-19 digits), or null. */
export function telegramNumericUserId(value: unknown): string | null {
  return userId(value);
}

/** Extracts the bot's own numeric user ID from `TELEGRAM_BOT_TOKEN` (`<botId>:<secret>`). */
export function botIdFromToken(botToken: string): string | null {
  const prefix = botToken.split(":")[0] ?? "";
  return TELEGRAM_USER_ID_PATTERN.test(prefix) ? prefix : null;
}

/** Extracts the original sender from a forwarded Telegram message (supports both legacy `forward_from` and Bot API 7 `forward_origin`). */
export function extractForwardedUser(
  message?: TelegramMessage | null,
): { id: string; username: string | null; name: string; isBot: boolean } | null {
  if (!message) return null;
  const src =
    message.forward_from ??
    (message.forward_origin?.type === "user" ? message.forward_origin.sender_user : undefined);
  if (!src) return null;
  const id = userId(src.id);
  if (!id) return null;
  const username = typeof src.username === "string" && src.username.trim() ? src.username.trim() : null;
  const name =
    [text(src.first_name, 64), text(src.last_name, 64)].filter(Boolean).join(" ").slice(0, 64) ||
    (username ? `@${username}` : `User ${id}`);
  return { id, username, name, isBot: src.is_bot === true || Number(id) === TELEGRAM_SERVICE_ID };
}

/** Extracts the user picked via a `request_users` native picker (`users_shared` on the message). */
export function extractUsersShared(
  message?: TelegramMessage | null,
): { userId: string; username: string | null; name: string } | null {
  const shared = message?.users_shared?.users?.[0];
  const id = userId(shared?.user_id);
  if (!id) return null;
  const username = typeof shared?.username === "string" && shared.username.trim() ? shared.username.trim() : null;
  const name =
    [text(shared?.first_name, 64), text(shared?.last_name, 64)].filter(Boolean).join(" ") ||
    (username ? `@${username}` : `User ${id}`);
  return { userId: id, username, name };
}

/**
 * A profile for a Telegram user ID the bot can't see (hasn't met the user, or they blocked it):
 * only the numeric ID itself is known, the name is a placeholder, never presented as verified.
 */
export function unseenTelegramProfile(id: string): AccountProfile {
  return {
    handle: id,
    userId: id,
    name: `Telegram User #${id}`,
    avatarUrl: null,
    unverifiedProfile: true,
  };
}

/**
 * Whether a string is a numeric Telegram user ID Fazer may escrow to even when the bot can't see it:
 * a valid user ID that isn't Telegram's service account or the bot itself.
 */
export function isPayableTelegramUserId(id: string, botToken: string | null): boolean {
  if (!TELEGRAM_USER_ID_PATTERN.test(id)) return false;
  if (id === String(TELEGRAM_SERVICE_ID)) return false;
  const botId = botToken ? botIdFromToken(botToken) : null;
  return botId === null || id !== botId;
}

export { TELEGRAM_SERVICE_ID };
