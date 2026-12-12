import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import type { Database } from "@/db/client";
import { xOauthFlows } from "@/db/schema";
import type { LinkedAccount, OAuthError } from "./api/contract";
import { openClaimSession } from "./claim-sessions";
import { sha256 } from "./hash";
import { linkIdentity } from "./identities";
import type { Platform } from "./platforms";

/**
 * Signing in on a platform's own site with OAuth 2 and PKCE (X today; GitHub and the platforms after it
 * through the same code), to link the account to a Fazer user or to claim what's held for it. Whoever
 * links an account receives the payments sent to it, so a sign-in counts only when all of these hold:
 *   - it comes back to the browser that started it (a flow cookie, of which only the hash is stored);
 *   - for the platform it was started for, and the purpose it was started for;
 *   - its state matches, and it's unexpired and unused (any answer uses it up);
 *   - the platform confirms the account through the PKCE code exchange;
 *   - for a link, the same Google user is still signed in.
 * A claim needs no Fazer account: success opens a short claim session for the account (claim-sessions.ts).
 */

export const OAUTH_FLOW_TTL_MS = 10 * 60 * 1000;

/** The account a sign-in proves: its ID on the platform, never the username, which is for display. */
export interface OAuthIdentity {
  id: string;
  username: string;
  /** When the account was created, if the platform says. */
  accountCreatedAt?: Date | null;
}

/** One platform's OAuth sign-in: where to send the browser, and what account the code it brings back proves. */
export interface OAuthProvider {
  authorizeUrl(p: { state: string; challenge: string }): string;
  /** Throws when the platform doesn't confirm the account. */
  exchange(p: { code: string; verifier: string }): Promise<OAuthIdentity>;
}

export type OAuthPurpose = "link" | "claim";
export type OAuthFlowRow = typeof xOauthFlows.$inferSelect;
export type OAuthFlowFailure = "no_flow" | "already_used" | "expired" | "state_mismatch";

const CLAIM_RETURN_PATH = /^\/(claim(\/[A-Za-z0-9_-]{43})?|instantclaim(\/[a-z]+)?)$/;

/**
 * Where linking an account may return: the surfaces that offer it. Same-site paths only, so a
 * crafted `?return=` can never become an open redirect when the callback builds `new URL(path, site)`.
 */
export const LINK_RETURN_PATHS = /^\/(settings|claim(\/[A-Za-z0-9_-]{43})?|instantclaim(\/[a-z]+)?)$/;

function sameString(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** A PKCE verifier and its S256 challenge (RFC 7636). */
export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: pkceChallenge(verifier) };
}

export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/** A new sign-in: a random cookie (stored only as a hash), state and PKCE verifier, and where to send the browser. */
export async function startOAuthFlow(
  db: Database,
  p: { platform: Platform; provider: OAuthProvider; purpose: OAuthPurpose; userId?: string; returnPath?: string; now?: Date },
): Promise<{ flowToken: string; authorizeUrl: string }> {
  if (p.purpose === "claim" && !CLAIM_RETURN_PATH.test(p.returnPath ?? "")) {
    throw new Error("Claim flows return only to /claim or /claim/<token>");
  }
  if (p.purpose === "link" && p.returnPath != null && !LINK_RETURN_PATHS.test(p.returnPath)) {
    throw new Error("Link flows return only to settings or claim surfaces");
  }
  const now = p.now ?? new Date();
  const flowToken = randomBytes(32).toString("base64url");
  // The prefix only routes a callback that arrives without its cookie to the right error page; the whole
  // state must still match the stored one, so changing it just fails the flow.
  const state = `${p.purpose === "claim" ? "c" : "l"}.${randomBytes(32).toString("base64url")}`;
  const { verifier, challenge } = pkcePair();

  await db.insert(xOauthFlows).values({
    platform: p.platform,
    cookieHash: sha256(flowToken),
    state,
    codeVerifier: verifier,
    purpose: p.purpose,
    userId: p.purpose === "link" ? (p.userId ?? null) : null,
    returnPath: p.returnPath ?? null,
    createdAt: now,
    expiresAt: new Date(now.getTime() + OAUTH_FLOW_TTL_MS),
  });
  return { flowToken, authorizeUrl: p.provider.authorizeUrl({ state, challenge }) };
}

/** Which kind of sign-in a callback belongs to, read from the state's prefix (routing only, never trust). */
export function oauthPurposeFromState(state: string | null | undefined): OAuthPurpose {
  return state?.startsWith("c.") ? "claim" : "link";
}

/**
 * Use up the sign-in this browser started, atomically: any callback, valid or not, consumes it. A sign-in
 * for another platform or the other purpose is invisible here, so a link can never complete a claim, an
 * X callback can never complete another platform's sign-in, or the reverse.
 */
export async function consumeOAuthFlow(
  db: Database,
  p: { platform: Platform; flowToken: string | undefined; state: string | null | undefined; purpose: OAuthPurpose; now: Date },
): Promise<{ ok: true; flow: OAuthFlowRow } | { ok: false; reason: OAuthFlowFailure }> {
  if (!p.flowToken) return { ok: false, reason: "no_flow" };
  const mine = and(eq(xOauthFlows.cookieHash, sha256(p.flowToken)), eq(xOauthFlows.platform, p.platform), eq(xOauthFlows.purpose, p.purpose));

  const [flow] = await db
    .update(xOauthFlows)
    .set({ consumedAt: p.now })
    .where(and(mine, isNull(xOauthFlows.consumedAt)))
    .returning();
  if (!flow) {
    const [used] = await db.select({ id: xOauthFlows.id }).from(xOauthFlows).where(mine);
    return { ok: false, reason: used ? "already_used" : "no_flow" };
  }
  if (flow.expiresAt.getTime() <= p.now.getTime()) return { ok: false, reason: "expired" };
  if (!p.state || !sameString(p.state, flow.state)) return { ok: false, reason: "state_mismatch" };
  return { ok: true, flow };
}

/** Honour a cancel on the platform, then exchange the code with the flow's PKCE verifier. */
async function exchangeCode(
  flow: OAuthFlowRow,
  p: { code?: string | null; error?: string | null; provider: OAuthProvider },
): Promise<{ ok: true; identity: OAuthIdentity } | { ok: false; reason: "cancelled" | "provider_failed" }> {
  if (p.error) return { ok: false, reason: "cancelled" };
  if (!p.code) return { ok: false, reason: "provider_failed" };
  try {
    return { ok: true, identity: await p.provider.exchange({ code: p.code, verifier: flow.codeVerifier }) };
  } catch {
    return { ok: false, reason: "provider_failed" };
  }
}

export type OAuthLinkResult = { ok: true; account: LinkedAccount } | { ok: false; reason: OAuthError };

/** The link-specific checks once the sign-in is used up: the same Google user, then the platform's word. */
export async function finishOAuthLink(
  db: Database,
  flow: OAuthFlowRow,
  p: { code?: string | null; error?: string | null; sessionUserId: string | undefined; provider: OAuthProvider },
): Promise<OAuthLinkResult> {
  if (!flow.userId || !p.sessionUserId || p.sessionUserId !== flow.userId) return { ok: false, reason: "wrong_user" };
  const exchanged = await exchangeCode(flow, p);
  if (!exchanged.ok) return exchanged;
  const { identity } = exchanged;
  const linked = await linkIdentity(db, flow.userId, flow.platform, {
    accountId: identity.id,
    username: identity.username,
    accountCreatedAt: identity.accountCreatedAt ?? null,
  });
  return linked.ok ? linked : { ok: false, reason: linked.reason };
}

export type OAuthClaimResult =
  | { ok: true; sessionToken: string; returnPath: string; account: LinkedAccount }
  | { ok: false; reason: OAuthFlowFailure | "cancelled" | "provider_failed" };

/** Once the sign-in is used up: the platform's word, then a claim session for the account it proves. */
export async function finishOAuthClaim(
  db: Database,
  flow: OAuthFlowRow,
  p: { code?: string | null; error?: string | null; provider: OAuthProvider; now?: Date },
): Promise<OAuthClaimResult> {
  const exchanged = await exchangeCode(flow, p);
  if (!exchanged.ok) return exchanged;
  const { identity } = exchanged;
  const sessionToken = await openClaimSession(
    db,
    { platform: flow.platform, accountId: identity.id, username: identity.username, accountCreatedAt: identity.accountCreatedAt ?? null },
    p.now,
  );
  return { ok: true, sessionToken, returnPath: flow.returnPath ?? "/claim", account: { accountId: identity.id, username: identity.username } };
}
