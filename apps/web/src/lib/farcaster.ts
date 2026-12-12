import type { AccountLookup, AccountProfile } from "./account-lookup";
import { FARCASTER_USERNAME } from "./platforms";

/**
 * Looking up Farcaster accounts, with no API key. The FID a payment goes to comes from Farcaster's name
 * registry (fnames.farcaster.xyz), which records every username as a transfer to a FID, signed by the
 * account's custody address. The name and photo shown beside it come from Farcaster's public API, and
 * must be for the same FID. Any doubt (an outage, an odd answer) blocks the payment; nothing ever falls
 * back to the username.
 */

const REGISTRY = "https://fnames.farcaster.xyz";
const API = "https://api.farcaster.xyz";

interface Transfer {
  timestamp?: unknown;
  username?: unknown;
  to?: unknown;
}

/** A FID: a positive whole number, as a decimal string. */
function fidOf(value: unknown): string | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? String(value) : null;
}

async function getJson(url: string, fetchImpl: typeof fetch): Promise<{ status: number; body: unknown } | null> {
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(10_000), headers: { accept: "application/json" } });
    return { status: res.status, body: await res.json().catch(() => null) };
  } catch {
    return null;
  }
}

/** The name and photo for a FID, or "mismatch" if Farcaster's API answers for a different account. */
async function profileOf(fid: string, fetchImpl: typeof fetch): Promise<{ name: string | null; avatarUrl: string | null } | "mismatch" | null> {
  const got = await getJson(`${API}/v2/user?fid=${fid}`, fetchImpl);
  if (!got || got.status !== 200) return null;
  const user = (got.body as { result?: { user?: { fid?: unknown; displayName?: unknown; pfp?: { url?: unknown } } } } | null)?.result?.user;
  if (!user) return null;
  if (fidOf(user.fid) !== fid) return "mismatch";
  const name = typeof user.displayName === "string" && user.displayName.trim() ? user.displayName.trim().slice(0, 64) : null;
  const url = user.pfp?.url;
  return { name, avatarUrl: typeof url === "string" && /^https:\/\/\S+$/.test(url) ? url : null };
}

export async function lookupFarcasterUser(username: string, fetchImpl: typeof fetch = fetch): Promise<AccountLookup> {
  if (!FARCASTER_USERNAME.test(username)) return { ok: false, reason: "not_found" };

  const got = await getJson(`${REGISTRY}/transfers/current?name=${encodeURIComponent(username)}`, fetchImpl);
  if (!got) return { ok: false, reason: "unavailable" };
  if (got.status === 404) return { ok: false, reason: "not_found" };
  if (got.status !== 200) return { ok: false, reason: "unavailable" };
  const transfer = (got.body as { transfer?: Transfer } | null)?.transfer;
  if (!transfer || transfer.username !== username) return { ok: false, reason: "unavailable" };
  // A transfer to FID 0 is the name being given up: nobody holds it now.
  if (transfer.to === 0) return { ok: false, reason: "not_found" };
  const fid = fidOf(transfer.to);
  if (!fid) return { ok: false, reason: "unavailable" };

  const profile = await profileOf(fid, fetchImpl);
  if (profile === "mismatch") return { ok: false, reason: "unavailable" };
  return { ok: true, user: { handle: username, userId: fid, name: profile?.name ?? username, avatarUrl: profile?.avatarUrl ?? null } };
}

/** The registry's answer, or a throw when it didn't give one: an outage must never pass for "nothing there". */
async function registry(path: string, fetchImpl: typeof fetch): Promise<{ status: number; body: unknown }> {
  const got = await getJson(`${REGISTRY}${path}`, fetchImpl);
  if (!got || (got.status !== 200 && got.status !== 404)) throw new Error(`Farcaster's name registry didn't answer (${got?.status ?? "no response"})`);
  return got;
}

/**
 * When a FID got its first Farcaster name, the closest thing Farcaster keeps to when the account was made:
 * apps register a name as they create the account. Null if the registry has no name for it; throws if the
 * registry doesn't answer, since a claim session made without the age would refuse every claim.
 */
export async function farcasterAccountSince(fid: string, fetchImpl: typeof fetch = fetch): Promise<Date | null> {
  const got = await registry(`/transfers?fid=${fid}`, fetchImpl);
  if (got.status !== 200) return null;
  const transfers = (got.body as { transfers?: Transfer[] } | null)?.transfers;
  if (!Array.isArray(transfers)) throw new Error("Farcaster's name registry answered oddly");
  const times = transfers
    .filter((t) => fidOf(t.to) === fid && typeof t.timestamp === "number" && t.timestamp > 0)
    .map((t) => t.timestamp as number);
  return times.length ? new Date(Math.min(...times) * 1000) : null;
}

/** A FID's username now, from the registry; null if it has none; throws if the registry doesn't answer. */
export async function farcasterUsernameOf(fid: string, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  const got = await registry(`/transfers/current?fid=${fid}`, fetchImpl);
  if (got.status !== 200) return null;
  const transfer = (got.body as { transfer?: Transfer } | null)?.transfer;
  return transfer && fidOf(transfer.to) === fid && typeof transfer.username === "string" && FARCASTER_USERNAME.test(transfer.username)
    ? transfer.username
    : null;
}

/**
 * Lookup with a short cache for the send screen's live preview, like X's. The send route passes
 * `fresh: true`, so the FID a payment goes to is always read from the registry at send time. Failures are
 * never cached.
 */
export function createFarcasterLookup(p: { fetchImpl?: typeof fetch; ttlMs?: number; now?: () => number } = {}) {
  const ttl = p.ttlMs ?? 60_000;
  const now = p.now ?? Date.now;
  const cache = new Map<string, { at: number; user: AccountProfile }>();

  return async function lookup(username: string, opts: { fresh?: boolean } = {}): Promise<AccountLookup> {
    const hit = cache.get(username);
    if (!opts.fresh && hit && now() - hit.at < ttl) return { ok: true, user: hit.user };

    const result = await lookupFarcasterUser(username, p.fetchImpl);
    if (result.ok) {
      cache.set(username, { at: now(), user: result.user });
      if (cache.size > 5_000) cache.delete(cache.keys().next().value!);
    }
    return result;
  };
}
