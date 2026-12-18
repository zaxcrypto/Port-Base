import { z } from "zod";
import { X_USER_ID, X_USERNAME } from "./x-handle";
import { oauth1Header, type OAuth1Credentials } from "./x-oauth1";

/**
 * The Fazer bot on X, for pay from X replies (#117): reading the posts that mention it, and replying in
 * the thread as it. Reading uses the app's bearer token; replying uses the bot account's OAuth 1.0a token,
 * from scripts/x-bot-connect.mjs.
 */

const botSchema = z.object({
  X_BOT_USER_ID: z.string().regex(X_USER_ID, "X_BOT_USER_ID must be the bot account's numeric X user ID"),
  X_BOT_USERNAME: z.string().regex(X_USERNAME, "X_BOT_USERNAME must be the bot's username, without @"),
  // The X app's OAuth 1.0a consumer key and secret (the developer console's "Consumer Key").
  X_CONSUMER_KEY: z.string().min(1),
  X_CONSUMER_SECRET: z.string().min(1),
  // The bot account's OAuth 1.0a access token, which doesn't expire.
  X_BOT_ACCESS_TOKEN: z.string().min(1),
  X_BOT_ACCESS_TOKEN_SECRET: z.string().min(1),
});
export type XBotEnv = z.infer<typeof botSchema>;

/**
 * The bot's settings, read on use. Null when none are set, which turns pay from X replies off; some but
 * not all of them throws, so a half-finished setup can't run.
 */
export function xBotEnv(env: Record<string, string | undefined> = process.env): XBotEnv | null {
  if (Object.keys(botSchema.shape).every((key) => !env[key])) return null;
  return botSchema.parse(env);
}

export function botCredentials(env: XBotEnv): OAuth1Credentials {
  return {
    consumerKey: env.X_CONSUMER_KEY,
    consumerSecret: env.X_CONSUMER_SECRET,
    token: env.X_BOT_ACCESS_TOKEN,
    tokenSecret: env.X_BOT_ACCESS_TOKEN_SECRET,
  };
}

/** A post that mentions the bot, with what X says about it: who wrote it, and what it replies to. */
export interface XMention {
  id: string;
  /** X's own record of who wrote it: the only identity that counts. */
  authorId: string;
  authorUsername: string | null;
  /** When the author's X account was made, from X's user data; null if X didn't say. */
  authorCreatedAt?: string | null;
  text: string;
  conversationId: string;
  createdAt: string;
  /** Set when the post is a reply: who wrote the post it answers. */
  inReplyToUserId: string | null;
  inReplyToUsername: string | null;
  /** Tweet ID of the post this post replies to, when referenced_tweets includes `replied_to`. */
  repliedToId?: string | null;
  /** The post's edit history, oldest first. An edit gets a new post ID after the original's. */
  editHistoryIds: string[];
  /** The accounts the text @mentions, by ID. */
  mentionIds: string[];
  /** Resolved `{ id, username }` pairs from `entities.mentions` when X included usernames. */
  mentions?: { id: string; username: string }[];
  /** How the post refers to others: "replied_to", "quoted", "retweeted". */
  referencedTypes: string[];
  /**
   * The post it replies to, when X returned it: its author, and whom its text mentions. A reply starts
   * with those accounts on its own, so a mention of the bot counts as typed only when this post had none.
   */
  repliedTo: { id: string; authorId: string; mentionIds: string[] } | null;
}

/** Thrown on HTTP 429 so callers can pause until X's rate-limit window resets instead of hammering. */
export class XRateLimitError extends Error {
  readonly resetAtMs: number;
  constructor(message: string, resetAtMs: number) {
    super(message);
    this.name = "XRateLimitError";
    this.resetAtMs = resetAtMs;
  }
}

/** 429 -> XRateLimitError carrying the `x-rate-limit-reset` epoch (falls back to +15 minutes). */
function raiseForStatus(res: Response, what: string): void {
  if (res.status === 429) {
    const resetHeader = Number(res.headers.get("x-rate-limit-reset"));
    const resetAtMs = Number.isFinite(resetHeader) && resetHeader > 0 ? resetHeader * 1000 : Date.now() + 15 * 60 * 1000;
    throw new XRateLimitError(`${what} rate limited: HTTP 429`, resetAtMs);
  }
  throw new Error(`${what} failed: HTTP ${res.status}`);
}

const str = (v: unknown): v is string => typeof v === "string";
const numericId = (v: unknown): v is string => str(v) && X_USER_ID.test(v);

interface RawPost {
  id?: unknown;
  author_id?: unknown;
  text?: unknown;
  conversation_id?: unknown;
  created_at?: unknown;
  in_reply_to_user_id?: unknown;
  edit_history_tweet_ids?: unknown;
  referenced_tweets?: { type?: unknown; id?: unknown }[];
  entities?: { mentions?: { id?: unknown; username?: unknown }[] };
}

const mentionsOf = (p: RawPost) => (p.entities?.mentions ?? []).map((m) => m.id).filter(numericId);
const resolvedMentionsOf = (p: RawPost): { id: string; username: string }[] =>
  (p.entities?.mentions ?? []).flatMap((m) =>
    numericId(m.id) && str(m.username) && X_USERNAME.test(m.username) ? [{ id: m.id, username: m.username }] : [],
  );

/**
 * Turns X's post into an XMention, or null when something it must be able to trust is missing.
 * `usernames` and `posts` are the response's `includes`, by ID.
 */
export function toMention(
  p: RawPost,
  usernames: Map<string, string>,
  posts: Map<string, RawPost> = new Map(),
  createdAts: Map<string, string> = new Map(),
): XMention | null {
  if (!numericId(p.id) || !numericId(p.author_id) || !str(p.text) || !numericId(p.conversation_id) || !str(p.created_at)) return null;
  if (Number.isNaN(Date.parse(p.created_at))) return null;
  const authorUsername = usernames.get(p.author_id) ?? null;
  const inReplyTo = numericId(p.in_reply_to_user_id) ? p.in_reply_to_user_id : null;
  const parentId = (p.referenced_tweets ?? []).find((r) => r.type === "replied_to")?.id;
  const parent = numericId(parentId) ? posts.get(parentId) : undefined;
  const authorCreatedAt = createdAts.get(p.author_id);
  const mentions = resolvedMentionsOf(p);
  return {
    id: p.id,
    authorId: p.author_id,
    authorUsername,
    ...(authorCreatedAt ? { authorCreatedAt } : {}),
    text: p.text,
    conversationId: p.conversation_id,
    createdAt: p.created_at,
    inReplyToUserId: inReplyTo,
    inReplyToUsername: inReplyTo ? (usernames.get(inReplyTo) ?? mentions.find((m) => m.id === inReplyTo)?.username ?? null) : null,
    ...(numericId(parentId) ? { repliedToId: parentId } : {}),
    editHistoryIds: Array.isArray(p.edit_history_tweet_ids) ? p.edit_history_tweet_ids.filter(numericId) : [],
    mentionIds: mentionsOf(p),
    ...(mentions.length > 0 ? { mentions } : {}),
    referencedTypes: (p.referenced_tweets ?? []).map((r) => r.type).filter(str),
    repliedTo:
      parent && numericId(parentId) && numericId(parent.author_id) ? { id: parentId, authorId: parent.author_id, mentionIds: mentionsOf(parent) } : null,
  };
}

/** The most pages one read takes, 100 posts each; any more wait for the next read. */
const MAX_PAGES = 5;
/** A call to X that takes longer is dropped, so a slow X can't hold up the pass (and its lock). */
const TIMEOUT_MS = 15_000;

/**
 * Posts that mention the bot, newer than `sinceId` (or than `startTime` on the first read), from the
 * bot's mentions timeline with the app's bearer token. `newestId` is where the next read starts.
 */
export async function fetchXMentions(p: {
  botUserId: string;
  sinceId: string | null;
  startTime: Date;
  bearer: string;
  fetchImpl?: typeof fetch;
}): Promise<{ posts: XMention[]; newestId: string | null }> {
  const posts: XMention[] = [];
  let newestId: string | null = null;
  let next: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = new URL(`https://api.x.com/2/users/${p.botUserId}/mentions`);
    url.searchParams.set("max_results", "100");
    url.searchParams.set(
      "tweet.fields",
      "author_id,conversation_id,created_at,in_reply_to_user_id,referenced_tweets,edit_history_tweet_ids,entities",
    );
    if (p.sinceId) url.searchParams.set("since_id", p.sinceId);
    else url.searchParams.set("start_time", p.startTime.toISOString());
    if (next) url.searchParams.set("pagination_token", next);

    const res = await (p.fetchImpl ?? fetch)(url, { headers: { authorization: `Bearer ${p.bearer}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) raiseForStatus(res, "X mentions");
    const body = (await res.json()) as {
      data?: RawPost[];
      includes?: { users?: { id?: unknown; username?: unknown; created_at?: unknown }[]; tweets?: RawPost[] };
      meta?: { newest_id?: unknown; next_token?: unknown };
    };
    const usernames = new Map<string, string>();
    const createdAts = new Map<string, string>();
    for (const u of body.includes?.users ?? []) {
      if (numericId(u.id) && str(u.username)) usernames.set(u.id, u.username);
      if (numericId(u.id) && str(u.created_at) && !Number.isNaN(Date.parse(u.created_at))) createdAts.set(u.id, u.created_at);
    }
    const included = new Map<string, RawPost>();
    for (const t of body.includes?.tweets ?? []) if (numericId(t.id)) included.set(t.id, t);
    for (const raw of body.data ?? []) {
      const mention = toMention(raw, usernames, included, createdAts);
      if (mention) posts.push(mention);
    }
    // Newest first: the first page's newest ID is where the next read starts.
    const newest = body.meta?.newest_id;
    if (page === 0 && numericId(newest)) newestId = newest;
    const token = body.meta?.next_token;
    next = str(token) ? token : null;
    if (!next) break;
  }
  return { posts, newestId };
}

/** Posts `text` as the bot, in reply to `inReplyTo`; returns the new post's ID. */
export async function postXReply(p: { credentials: OAuth1Credentials; inReplyTo: string; text: string; fetchImpl?: typeof fetch }): Promise<string> {
  const url = "https://api.x.com/2/tweets";
  const res = await (p.fetchImpl ?? fetch)(url, {
    method: "POST",
    headers: { authorization: oauth1Header({ method: "POST", url, credentials: p.credentials }), "content-type": "application/json" },
    body: JSON.stringify({ text: p.text, reply: { in_reply_to_tweet_id: p.inReplyTo } }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) raiseForStatus(res, "X reply");
  const body = (await res.json().catch(() => null)) as { data?: { id?: unknown } } | null;
  const id = body?.data?.id;
  if (!numericId(id)) throw new Error("X reply returned no post ID");
  return id;
}

/**
 * Lazily fetches a replied-to parent post when needed for an opted-in Pay-from-X-reply command.
 * Avoids requesting expensive `expansions` on every spam/stranger mention.
 */
export async function fetchXParentTweet(p: {
  tweetId: string;
  bearer: string;
  fetchImpl?: typeof fetch;
}): Promise<{ id: string; authorId: string; authorUsername: string | null; mentionIds: string[] } | null> {
  if (!numericId(p.tweetId)) return null;
  const url = new URL(`https://api.x.com/2/tweets/${p.tweetId}`);
  url.searchParams.set("tweet.fields", "author_id,entities");
  url.searchParams.set("expansions", "author_id");
  url.searchParams.set("user.fields", "username");

  const res = await (p.fetchImpl ?? fetch)(url, { headers: { authorization: `Bearer ${p.bearer}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (res.status === 404) return null;
  if (!res.ok) raiseForStatus(res, "X tweet lookup");

  const body = (await res.json().catch(() => null)) as {
    data?: RawPost;
    includes?: { users?: { id?: unknown; username?: unknown }[] };
  } | null;
  const tweet = body?.data;
  if (!tweet || !numericId(tweet.id) || !numericId(tweet.author_id)) return null;
  const authorUser = (body?.includes?.users ?? []).find((u) => u.id === tweet.author_id);
  const authorUsername = authorUser && str(authorUser.username) && X_USERNAME.test(authorUser.username) ? authorUser.username : null;
  return {
    id: tweet.id,
    authorId: tweet.author_id,
    authorUsername,
    mentionIds: mentionsOf(tweet),
  };
}

/**
 * Lazily fetches a user's username and `created_at` when an eligible unlinked recipient claims via X mention.
 */
export async function fetchXUserById(p: {
  userId: string;
  bearer: string;
  fetchImpl?: typeof fetch;
}): Promise<{ id: string; username: string | null; createdAt: string | null } | null> {
  if (!numericId(p.userId)) return null;
  const url = new URL(`https://api.x.com/2/users/${p.userId}`);
  url.searchParams.set("user.fields", "username,created_at");

  const res = await (p.fetchImpl ?? fetch)(url, { headers: { authorization: `Bearer ${p.bearer}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (res.status === 404) return null;
  if (!res.ok) raiseForStatus(res, "X user lookup");

  const body = (await res.json().catch(() => null)) as {
    data?: { id?: unknown; username?: unknown; created_at?: unknown };
  } | null;
  const user = body?.data;
  if (!user || user.id !== p.userId) return null;
  const username = str(user.username) && X_USERNAME.test(user.username) ? user.username : null;
  const createdAt = str(user.created_at) && !Number.isNaN(Date.parse(user.created_at)) ? new Date(user.created_at).toISOString() : null;
  return { id: user.id, username, createdAt };
}

/** X recent search reaches at most 7 days back; stay a safe margin inside it. */
const SEARCH_LOOKBACK_MS = 6 * 24 * 60 * 60 * 1000 + 23 * 60 * 60 * 1000;

/**
 * Recent-search variant of `fetchXMentions` for waitlist-targeted claim ingestion: the caller's
 * query selects the posts (typically `from:<waitlist handles> @<bot>`), `sinceId` resumes where the
 * last pass left off, and `truncated` marks that pagination ran out so the cursor must not advance.
 */
export async function searchXClaimMentions(p: {
  query: string;
  sinceId: string | null;
  startTime: Date;
  bearer: string;
  fetchImpl?: typeof fetch;
  maxPages?: number;
}): Promise<{ posts: XMention[]; newestId: string | null; truncated: boolean }> {
  const posts: XMention[] = [];
  let newestId: string | null = null;
  let next: string | null = null;
  const maxPages = p.maxPages ?? 3;
  const startTime = new Date(Math.max(p.startTime.getTime(), Date.now() - SEARCH_LOOKBACK_MS));
  let truncated = false;
  for (let page = 0; page < maxPages; page++) {
    const url = new URL("https://api.x.com/2/tweets/search/recent");
    url.searchParams.set("query", p.query);
    url.searchParams.set("max_results", "100");
    url.searchParams.set(
      "tweet.fields",
      "author_id,conversation_id,created_at,in_reply_to_user_id,referenced_tweets,edit_history_tweet_ids,entities",
    );
    url.searchParams.set("expansions", "author_id");
    url.searchParams.set("user.fields", "username,created_at");
    if (p.sinceId) url.searchParams.set("since_id", p.sinceId);
    else url.searchParams.set("start_time", startTime.toISOString());
    if (next) url.searchParams.set("pagination_token", next);

    const res = await (p.fetchImpl ?? fetch)(url, { headers: { authorization: `Bearer ${p.bearer}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) raiseForStatus(res, "X search");
    const body = (await res.json()) as {
      data?: RawPost[];
      includes?: { users?: { id?: unknown; username?: unknown; created_at?: unknown }[]; tweets?: RawPost[] };
      meta?: { newest_id?: unknown; next_token?: unknown };
    };
    const usernames = new Map<string, string>();
    const createdAts = new Map<string, string>();
    for (const u of body.includes?.users ?? []) {
      if (numericId(u.id) && str(u.username)) usernames.set(u.id, u.username);
      if (numericId(u.id) && str(u.created_at) && !Number.isNaN(Date.parse(u.created_at))) createdAts.set(u.id, u.created_at);
    }
    const included = new Map<string, RawPost>();
    for (const t of body.includes?.tweets ?? []) if (numericId(t.id)) included.set(t.id, t);
    for (const raw of body.data ?? []) {
      const mention = toMention(raw, usernames, included, createdAts);
      if (mention) posts.push(mention);
    }
    const newest = body.meta?.newest_id;
    if (page === 0 && numericId(newest)) newestId = newest;
    const token = body.meta?.next_token;
    next = str(token) ? token : null;
    if (!next) break;
    if (page === maxPages - 1) truncated = true;
  }
  if (next) truncated = true;
  return { posts, newestId, truncated };
}
