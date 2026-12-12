import { z } from "zod";
import type { OAuthProvider } from "./oauth";
import { X_USER_ID } from "./x-handle";

/** X OAuth 2.0 with PKCE. Fazer only needs the numeric user ID, once, at link or claim time. */

export { X_USERNAME, X_USER_ID } from "./x-handle";

/** No offline.access: Fazer keeps no X tokens after reading the user ID. */
export const X_SCOPES = "tweet.read users.read";

const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//;

const xEnvSchema = z.object({
  // X developer portal: OAuth 2.0 confidential client (developer.x.com).
  X_CLIENT_ID: z.string().min(1),
  X_CLIENT_SECRET: z.string().min(1),
  X_REDIRECT_URI: z
    .url()
    .refine((u) => new URL(u).pathname === "/api/x/callback", "X_REDIRECT_URI must point at /api/x/callback")
    .refine((u) => u.startsWith("https://") || LOCAL.test(u), "X_REDIRECT_URI must use https"),
});

export type XEnv = z.infer<typeof xEnvSchema>;

/** X OAuth settings, parsed on use so the build needs none of them. */
export function xEnv(env: Record<string, string | undefined> = process.env): XEnv {
  return xEnvSchema.parse(env);
}

/** App-only bearer token (X developer portal > Keys and tokens) for public profile lookups. */
export function xBearerToken(env: Record<string, string | undefined> = process.env): string {
  return z.string().min(1, "X_BEARER_TOKEN must be set").parse(env.X_BEARER_TOKEN);
}

/**
 * The caller stores `state` and the PKCE verifier server-side, bound to the browser session that
 * started the flow, and rejects a callback that arrives in any other session.
 */
export function authorizeUrl(p: { clientId: string; redirectUri: string; state: string; challenge: string }): string {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: p.clientId,
    redirect_uri: p.redirectUri,
    scope: X_SCOPES,
    state: p.state,
    code_challenge: p.challenge,
    code_challenge_method: "S256",
  });
  return `https://x.com/i/oauth2/authorize?${query}`;
}

export interface XIdentity {
  id: string;
  username: string;
  /** When the X account was created, if X said; claims check it against a minimum age. */
  accountCreatedAt?: Date | null;
}

/** Exchange the callback code, read the user's own profile, then drop the token. */
export async function verifyXUser(
  p: {
    code: string;
    verifier: string;
    clientId: string;
    clientSecret: string;
    redirectUri: string;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<XIdentity> {
  const tokenRes = await fetchImpl("https://api.x.com/2/oauth2/token", {
    signal: AbortSignal.timeout(10_000),
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      authorization: `Basic ${Buffer.from(`${p.clientId}:${p.clientSecret}`).toString("base64")}`,
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: p.code,
      redirect_uri: p.redirectUri,
      code_verifier: p.verifier,
    }),
  });
  if (!tokenRes.ok) throw new Error(`X token exchange failed: HTTP ${tokenRes.status}`);
  const { access_token: accessToken } = (await tokenRes.json()) as { access_token?: string };
  if (!accessToken) throw new Error("X token exchange returned no access token");

  const meRes = await fetchImpl("https://api.x.com/2/users/me?user.fields=created_at", {
    signal: AbortSignal.timeout(10_000),
    headers: { authorization: `Bearer ${accessToken}` },
  });
  if (!meRes.ok) throw new Error(`X users/me failed: HTTP ${meRes.status}`);
  const { data } = (await meRes.json()) as { data?: { id?: string; username?: string; created_at?: string } };
  if (!data?.id || !X_USER_ID.test(data.id) || !data.username) throw new Error("X users/me returned an incomplete profile");
  const created = data.created_at ? new Date(data.created_at) : null;
  return { id: data.id, username: data.username, accountCreatedAt: created && !Number.isNaN(created.getTime()) ? created : null };
}

/** Signing in with X, for oauth.ts: X's consent screen, then its user ID from the code it sends back. */
export function xOAuthProvider(env: XEnv = xEnv()): OAuthProvider {
  return {
    authorizeUrl: ({ state, challenge }) => authorizeUrl({ clientId: env.X_CLIENT_ID, redirectUri: env.X_REDIRECT_URI, state, challenge }),
    exchange: ({ code, verifier }) =>
      verifyXUser({ code, verifier, clientId: env.X_CLIENT_ID, clientSecret: env.X_CLIENT_SECRET, redirectUri: env.X_REDIRECT_URI }),
  };
}
