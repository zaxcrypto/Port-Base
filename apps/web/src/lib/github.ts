import { z } from "zod";
import type { AccountLookup, AccountProfile } from "./account-lookup";
import type { OAuthIdentity, OAuthProvider } from "./oauth";
import { HANDLE_PATTERNS } from "./platforms";

/**
 * GitHub (#99): a username is looked up with GitHub's public users API, which gives the account's
 * permanent numeric ID (what a payment goes to; it stays the same through a rename) and when it was made.
 * Recipients prove the account by signing in with a GitHub OAuth app that asks for no scopes, so Fazer
 * reads only the public profile and never gets near anyone's code. Any doubt (an outage, a rate limit, an
 * odd answer) blocks the payment; nothing ever falls back to the username.
 */

const API = "https://api.github.com";
const GITHUB_ID = /^[1-9][0-9]{0,18}$/;

const githubEnvSchema = z.object({
  // A GitHub OAuth app (Settings > Developer settings > OAuth Apps), with its callback at /api/oauth/github/callback.
  GITHUB_CLIENT_ID: z.string().min(1),
  GITHUB_CLIENT_SECRET: z.string().min(1),
});
export type GitHubEnv = z.infer<typeof githubEnvSchema>;

/** The GitHub OAuth app, parsed on use so the build needs none of it. */
export function githubEnv(env: Record<string, string | undefined> = process.env): GitHubEnv {
  return githubEnvSchema.parse(env);
}

/** An optional token for lookups: 5,000 an hour instead of 60 an hour per IP. It needs no scopes. */
export function githubLookupToken(env: Record<string, string | undefined> = process.env): string | undefined {
  return env.GITHUB_TOKEN || undefined;
}

const headers = (token?: string): Record<string, string> => ({
  accept: "application/vnd.github+json",
  "x-github-api-version": "2022-11-28",
  // GitHub refuses requests without one.
  "user-agent": "dots-pay",
  ...(token ? { authorization: `Bearer ${token}` } : {}),
});

interface GitHubUser {
  id?: unknown;
  login?: unknown;
  name?: unknown;
  avatar_url?: unknown;
  created_at?: unknown;
  type?: unknown;
}

/** A GitHub ID: a positive whole number, as a decimal string. */
function idOf(value: unknown): string | null {
  return typeof value === "number" && Number.isSafeInteger(value) && GITHUB_ID.test(String(value)) ? String(value) : null;
}

const createdAt = (value: unknown): Date | null => {
  if (typeof value !== "string") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

export async function lookupGitHubUser(username: string, p: { token?: string; fetchImpl?: typeof fetch } = {}): Promise<AccountLookup> {
  if (!HANDLE_PATTERNS.github.test(username)) return { ok: false, reason: "not_found" };
  let res: Response;
  try {
    res = await (p.fetchImpl ?? fetch)(`${API}/users/${encodeURIComponent(username)}`, { signal: AbortSignal.timeout(10_000), headers: headers(p.token) });
  } catch {
    return { ok: false, reason: "unavailable" };
  }
  if (res.status === 404) return { ok: false, reason: "not_found" };
  if (!res.ok) return { ok: false, reason: "unavailable" };

  const user = (await res.json().catch(() => null)) as GitHubUser | null;
  // Organisations can't sign in to claim, so only people can be paid.
  if (user?.type === "Organization") return { ok: false, reason: "not_found" };
  const id = idOf(user?.id);
  const since = createdAt(user?.created_at);
  if (!user || user.type !== "User" || !id || typeof user.login !== "string" || user.login.toLowerCase() !== username.toLowerCase() || !since) {
    return { ok: false, reason: "unavailable" };
  }
  const name = typeof user.name === "string" && user.name.trim() ? user.name.trim().slice(0, 64) : user.login;
  const avatar = typeof user.avatar_url === "string" && /^https:\/\/\S+$/.test(user.avatar_url) ? user.avatar_url : null;
  return { ok: true, user: { handle: user.login, userId: id, name, avatarUrl: avatar, accountCreatedAt: since.toISOString() } };
}

/**
 * Lookup with a short cache for the send screen's live preview, like X's. The send route passes
 * `fresh: true`, so the ID a payment goes to is always read from GitHub at send time. Failures are
 * never cached.
 */
export function createGitHubLookup(p: { token?: string; fetchImpl?: typeof fetch; ttlMs?: number; now?: () => number } = {}) {
  const ttl = p.ttlMs ?? 60_000;
  const now = p.now ?? Date.now;
  const cache = new Map<string, { at: number; user: AccountProfile }>();

  return async function lookup(username: string, opts: { fresh?: boolean } = {}): Promise<AccountLookup> {
    const key = username.toLowerCase();
    const hit = cache.get(key);
    if (!opts.fresh && hit && now() - hit.at < ttl) return { ok: true, user: hit.user };

    const result = await lookupGitHubUser(username, { token: p.token, fetchImpl: p.fetchImpl });
    if (result.ok) {
      cache.set(key, { at: now(), user: result.user });
      if (cache.size > 5_000) cache.delete(cache.keys().next().value!);
    }
    return result;
  };
}

/**
 * Signing in with GitHub, for oauth.ts: GitHub's consent screen, then the account behind the code it
 * sends back. No scopes, so the token reads only the public profile, and Fazer revokes it straight after.
 */
export function githubOAuthProvider(p: { env: GitHubEnv; redirectUri: string; fetchImpl?: typeof fetch }): OAuthProvider {
  const fetchImpl = p.fetchImpl ?? fetch;
  const basic = `Basic ${Buffer.from(`${p.env.GITHUB_CLIENT_ID}:${p.env.GITHUB_CLIENT_SECRET}`).toString("base64")}`;
  return {
    authorizeUrl({ state, challenge }) {
      const query = new URLSearchParams({
        client_id: p.env.GITHUB_CLIENT_ID,
        redirect_uri: p.redirectUri,
        scope: "",
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
        allow_signup: "false",
      });
      return `https://github.com/login/oauth/authorize?${query}`;
    },
    async exchange({ code, verifier }): Promise<OAuthIdentity> {
      const tokenRes = await fetchImpl("https://github.com/login/oauth/access_token", {
    signal: AbortSignal.timeout(10_000),
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: p.env.GITHUB_CLIENT_ID,
          client_secret: p.env.GITHUB_CLIENT_SECRET,
          code,
          redirect_uri: p.redirectUri,
          code_verifier: verifier,
        }),
      });
      if (!tokenRes.ok) throw new Error(`GitHub token exchange failed: HTTP ${tokenRes.status}`);
      const { access_token: token } = (await tokenRes.json().catch(() => ({}))) as { access_token?: unknown };
      if (typeof token !== "string" || !token) throw new Error("GitHub token exchange returned no access token");

      try {
        const meRes = await fetchImpl(`${API}/user`, { signal: AbortSignal.timeout(10_000), headers: headers(token) });
        if (!meRes.ok) throw new Error(`GitHub /user failed: HTTP ${meRes.status}`);
        const me = (await meRes.json().catch(() => null)) as GitHubUser | null;
        const id = idOf(me?.id);
        if (!id || typeof me?.login !== "string" || !HANDLE_PATTERNS.github.test(me.login)) throw new Error("GitHub /user returned an incomplete profile");
        return { id, username: me.login, accountCreatedAt: createdAt(me.created_at) };
      } finally {
        // Fazer keeps no GitHub tokens: this one has done its job. Best effort; it holds no scopes anyway.
        await fetchImpl(`${API}/applications/${p.env.GITHUB_CLIENT_ID}/token`, {
    signal: AbortSignal.timeout(10_000),
          method: "DELETE",
          headers: { ...headers(), authorization: basic, "content-type": "application/json" },
          body: JSON.stringify({ access_token: token }),
        }).catch(() => undefined);
      }
    },
  };
}
