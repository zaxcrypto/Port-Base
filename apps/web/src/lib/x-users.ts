import { X_USERNAME, X_USER_ID } from "./x";

/**
 * Looking up an X handle with the app bearer token. A payment goes to the numeric user ID this returns,
 * so any doubt (rate limit, outage, odd response) is reported as a failure and the payment is blocked;
 * nothing ever falls back to the handle.
 */

export interface XProfile {
  handle: string;
  userId: string;
  name: string;
  avatarUrl: string | null;
  accountCreatedAt: string;
}

export type XLookup = { ok: true; user: XProfile } | { ok: false; reason: "not_found" | "unavailable" };

interface XUserBody {
  data?: { id?: unknown; username?: unknown; name?: unknown; created_at?: unknown; profile_image_url?: unknown };
  errors?: unknown[];
}

export async function lookupXUser(handle: string, bearer: string, fetchImpl: typeof fetch = fetch): Promise<XLookup> {
  if (!X_USERNAME.test(handle)) return { ok: false, reason: "not_found" };

  const url = new URL(`https://api.x.com/2/users/by/username/${handle}`);
  url.searchParams.set("user.fields", "created_at,profile_image_url");

  let res: Response;
  try {
    res = await fetchImpl(url, { signal: AbortSignal.timeout(10_000), headers: { authorization: `Bearer ${bearer}` } });
  } catch {
    return { ok: false, reason: "unavailable" };
  }
  if (res.status === 404) return { ok: false, reason: "not_found" };
  if (!res.ok) return { ok: false, reason: "unavailable" };

  const body = (await res.json().catch(() => ({}))) as XUserBody;
  const d = body.data;
  // X answers 200 with an errors array for unknown and suspended accounts.
  if (!d) return Array.isArray(body.errors) && body.errors.length > 0 ? { ok: false, reason: "not_found" } : { ok: false, reason: "unavailable" };

  if (
    typeof d.id !== "string" ||
    !X_USER_ID.test(d.id) ||
    typeof d.username !== "string" ||
    d.username.toLowerCase() !== handle.toLowerCase() ||
    typeof d.created_at !== "string" ||
    Number.isNaN(Date.parse(d.created_at))
  ) {
    return { ok: false, reason: "unavailable" };
  }

  const avatar = typeof d.profile_image_url === "string" && /^https:\/\/\S+$/.test(d.profile_image_url) ? d.profile_image_url : null;
  return {
    ok: true,
    user: {
      handle: d.username,
      userId: d.id,
      name: typeof d.name === "string" ? d.name : d.username,
      avatarUrl: avatar,
      accountCreatedAt: new Date(d.created_at).toISOString(),
    },
  };
}

/**
 * Lookup with a short cache for the send screen's live preview. The send route passes `fresh: true`,
 * so the ID a payment goes to is always read from X at send time. Failures are never cached.
 */
export function createXUserLookup(p: { bearer: string; fetchImpl?: typeof fetch; ttlMs?: number; now?: () => number }) {
  const ttl = p.ttlMs ?? 5 * 60_000;
  const now = p.now ?? Date.now;
  const cache = new Map<string, { at: number; user: XProfile }>();

  return async function lookup(handle: string, opts: { fresh?: boolean } = {}): Promise<XLookup> {
    const key = handle.toLowerCase();
    const hit = cache.get(key);
    if (!opts.fresh && hit && now() - hit.at < ttl) return { ok: true, user: hit.user };

    const result = await lookupXUser(handle, p.bearer, p.fetchImpl);
    if (result.ok) {
      cache.set(key, { at: now(), user: result.user });
      if (cache.size > 5_000) cache.delete(cache.keys().next().value!);
    }
    return result;
  };
}

export interface XPost {
  id: string;
  authorId: string;
  text: string;
  conversationId: string;
  createdAt: string;
  /** When the author's X account was made, from X's own user data; null if X didn't say. */
  authorCreatedAt: string | null;
}

/**
 * X recent search with the app bearer token, for claim by reply. Posts missing an author, conversation or
 * time are dropped: who wrote a reply is exactly what the caller must be able to trust. Each author's
 * account age comes in the same response, for the claim's account-age check.
 */
export async function searchXPosts(query: string, bearer: string, fetchImpl: typeof fetch = fetch): Promise<XPost[]> {
  const url = new URL("https://api.x.com/2/tweets/search/recent");
  url.searchParams.set("query", query);
  url.searchParams.set("tweet.fields", "author_id,created_at,conversation_id");
  url.searchParams.set("expansions", "author_id");
  url.searchParams.set("user.fields", "created_at");
  url.searchParams.set("max_results", "100");
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(10_000), headers: { authorization: `Bearer ${bearer}` } });
  if (!res.ok) throw new Error(`X search failed: HTTP ${res.status}`);
  const body = (await res.json()) as {
    data?: { id?: unknown; author_id?: unknown; text?: unknown; conversation_id?: unknown; created_at?: unknown }[];
    includes?: { users?: { id?: unknown; created_at?: unknown }[] };
  };
  const joined = new Map<string, string>();
  for (const u of body.includes?.users ?? []) {
    if (typeof u.id === "string" && typeof u.created_at === "string" && !Number.isNaN(Date.parse(u.created_at))) joined.set(u.id, u.created_at);
  }
  return (body.data ?? []).flatMap((p) =>
    typeof p.id === "string" &&
    typeof p.author_id === "string" &&
    /^\d+$/.test(p.author_id) &&
    typeof p.text === "string" &&
    typeof p.conversation_id === "string" &&
    typeof p.created_at === "string"
      ? [
          {
            id: p.id,
            authorId: p.author_id,
            text: p.text,
            conversationId: p.conversation_id,
            createdAt: p.created_at,
            authorCreatedAt: joined.get(p.author_id) ?? null,
          },
        ]
      : [],
  );
}
