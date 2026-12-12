import { eq, sql } from "drizzle-orm";
import { keccak256, toBytes } from "viem";
import { z } from "zod";
import type { Database } from "@/db/client";
import { accounts, identities, profiles, users } from "@/db/schema";
import type { AccountLookup } from "./account-lookup";
import type { OAuthIdentity, OAuthProvider } from "./oauth";
import { HANDLE_PATTERNS } from "./platforms";

/**
 * Google email payments & OAuth 2.0 PKCE claim verification.
 *
 * Unlike X/GitHub/Discord/Farcaster, Google offers no public directory turning an arbitrary unlinked email
 * into a Google `sub`, and Google `sub`s are 21 digits (exceeding Solidity `uint64`). Instead, Fazer
 * canonicalizes the verified email address (applying Gmail's own dot/plus/googlemail rules on consumer
 * Gmail domains, and exact lowercase matching on Google Workspace domains) and derives a deterministic
 * 63-bit positive integer ID in `[1, 9_000_000_000_000_000_000]`.
 *
 * Both the sender (`lookupGoogleAccount`) and the claimer (`googleOAuthProvider`, verifying
 * `email_verified === true` from Google's OpenID Connect `userinfo` endpoint) run the exact same pure
 * derivation, so `DotsPayEscrow`'s `keccak256("google" ‖ uint64 accountId ‖ salt)` matches 1-to-1 with
 * zero contract changes.
 */

const ACCOUNT_ID_MODULUS = 9_000_000_000_000_000_000n;

const googleOAuthSchema = z.object({
  GOOGLE_CLIENT_ID: z.string().min(1),
  GOOGLE_CLIENT_SECRET: z.string().min(1),
});
export type GoogleOAuthEnv = z.infer<typeof googleOAuthSchema>;

export function googleOAuthEnv(env: Record<string, string | undefined> = process.env): GoogleOAuthEnv {
  return googleOAuthSchema.parse(env);
}

/**
 * Canonicalizes an email address for account identity matching:
 * - Lowercases and trims.
 * - On `@gmail.com` and `@googlemail.com`, strips `.` and `+tag` in the local part and normalizes the
 *   domain to `@gmail.com`, matching Google's own inbox identity rules.
 * - On custom Google Workspace domains, preserves exact local-part characters in lowercase.
 */
export function canonicalGoogleEmail(raw: string): string | null {
  const trimmed = raw.trim();
  // Reject anything outside printable ASCII: characters like U+212A (Kelvin sign) lowercase into
  // ASCII letters, which would let a Unicode homoglyph canonicalize into someone else's mailbox.
  if (!/^[\x21-\x7e]+$/.test(trimmed)) return null;
  const lower = trimmed.toLowerCase();
  if (!HANDLE_PATTERNS.google.test(lower)) return null;
  const at = lower.indexOf("@");
  if (at <= 0) return null;
  const local = lower.slice(0, at);
  const domain = lower.slice(at + 1);
  if (domain === "gmail.com" || domain === "googlemail.com") {
    const baseLocal = local.split("+")[0]?.replace(/\./g, "") ?? "";
    if (!baseLocal) return null;
    return `${baseLocal}@gmail.com`;
  }
  return `${local}@${domain}`;
}

/** Deterministic 1..19 digit numeric ID (`uint64`-safe) for a canonicalized Google email. */
export function googleEmailAccountId(rawEmail: string): string {
  const canonical = canonicalGoogleEmail(rawEmail);
  if (!canonical) throw new Error("Invalid Google email address");
  const digest = keccak256(toBytes(`fazer:google-email:v1:${canonical}`));
  return ((BigInt(digest) % ACCOUNT_ID_MODULUS) + 1n).toString();
}

/**
 * Ensures the signed-in Fazer user's verified Google sign-in email is recorded in `identities` under
 * `platform = "google"`, so direct payments (`findDotsRecipient`) and `/api/claim/linked` work in O(1).
 * Requires the user's own row to carry `emailVerified` and a Better Auth `"google"` provider account,
 * callers never get to assert either.
 */
export async function ensureUserGoogleIdentity(
  database: Database,
  userId: string,
): Promise<{ accountId: string; username: string } | null> {
  const [user] = await database
    .select({ email: users.email, emailVerified: users.emailVerified })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!user || user.emailVerified !== true) return null;

  const [googleAccount] = await database
    .select({ id: accounts.id })
    .from(accounts)
    .where(sql`${accounts.userId} = ${userId} and ${accounts.providerId} = 'google'`)
    .limit(1);
  if (!googleAccount) return null;

  const canonical = canonicalGoogleEmail(user.email);
  if (!canonical) return null;
  const accountId = googleEmailAccountId(canonical);
  const username = user.email.trim().toLowerCase();

  await database
    .insert(identities)
    .values({
      userId,
      platform: "google",
      accountId,
      username,
      accountCreatedAt: null,
    })
    .onConflictDoNothing();

  return { accountId, username };
}

/**
 * Resolves a Google email for Send & Claim Check:
 * - If a verified Fazer user owns this email, syncs their `"google"` identity row (enabling instant direct
 *   wallet settlement when no escrow password/privacy is set) and returns their Fazer display profile.
 * - Otherwise returns a valid recipient profile backed by `googleEmailAccountId(email)` so `createPayment`
 *   locks the USDC safely in `DotsPayEscrow` for the recipient to claim via Google OAuth.
 */
export async function lookupGoogleAccount(
  database: Database,
  rawEmail: string,
): Promise<AccountLookup> {
  const canonical = canonicalGoogleEmail(rawEmail);
  if (!canonical) return { ok: false, reason: "not_found" };

  const cleanDisplayEmail = rawEmail.trim().toLowerCase();
  const accountId = googleEmailAccountId(canonical);

  try {
    const [matched] = await database
      .select({
        userId: users.id,
        userEmail: users.email,
        userName: users.name,
        emailVerified: users.emailVerified,
        profileDisplayName: profiles.displayName,
        profileAvatarUrl: profiles.avatarUrl,
      })
      .from(users)
      .leftJoin(profiles, eq(profiles.userId, users.id))
      .where(
        sql`${users.emailVerified} = true and exists (
          select 1 from ${accounts}
          where ${accounts.userId} = ${users.id} and ${accounts.providerId} = 'google'
        ) and (
          case
            when split_part(lower(${users.email}), '@', 2) in ('gmail.com', 'googlemail.com')
              then regexp_replace(split_part(split_part(lower(${users.email}), '@', 1), '+', 1), '\\.', '', 'g') || '@gmail.com'
            else lower(${users.email})
          end
        ) = ${canonical}`,
      )
      .limit(1);

    if (matched) {
      await ensureUserGoogleIdentity(database, matched.userId);
      const name =
        matched.profileDisplayName?.trim() ||
        matched.userName?.trim() ||
        cleanDisplayEmail.split("@")[0] ||
        cleanDisplayEmail;
      // The Fazer-assigned avatar only; `users.image` (the Google account picture) is never shown.
      const avatarUrl = matched.profileAvatarUrl || null;
      return {
        ok: true,
        user: {
          handle: cleanDisplayEmail,
          userId: accountId,
          name: name.slice(0, 64),
          avatarUrl,
        },
      };
    }
  } catch {
    return { ok: false, reason: "unavailable" };
  }

  const fallbackName = cleanDisplayEmail.split("@")[0] || cleanDisplayEmail;
  return {
    ok: true,
    user: {
      handle: cleanDisplayEmail,
      userId: accountId,
      name: fallbackName.slice(0, 64),
      avatarUrl: null,
    },
  };
}

interface GoogleUserInfo {
  sub?: unknown;
  email?: unknown;
  email_verified?: unknown;
  name?: unknown;
}

/**
 * Google OAuth 2.0 + PKCE provider for claiming escrowed funds (`/api/oauth/google/*`).
 * Requests `openid email profile`, requires `email_verified === true`, and revokes the short-lived
 * access token immediately after reading the verified email.
 */
export function googleOAuthProvider(p: {
  env: GoogleOAuthEnv;
  redirectUri: string;
  fetchImpl?: typeof fetch;
}): OAuthProvider {
  const fetchImpl = p.fetchImpl ?? fetch;
  return {
    authorizeUrl({ state, challenge }) {
      const query = new URLSearchParams({
        response_type: "code",
        client_id: p.env.GOOGLE_CLIENT_ID,
        redirect_uri: p.redirectUri,
        scope: "openid email profile",
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
        prompt: "select_account",
      });
      return `https://accounts.google.com/o/oauth2/v2/auth?${query.toString()}`;
    },
    async exchange({ code, verifier }): Promise<OAuthIdentity> {
      const tokenRes = await fetchImpl("https://oauth2.googleapis.com/token", {
    signal: AbortSignal.timeout(10_000),
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: new URLSearchParams({
          client_id: p.env.GOOGLE_CLIENT_ID,
          client_secret: p.env.GOOGLE_CLIENT_SECRET,
          code,
          redirect_uri: p.redirectUri,
          grant_type: "authorization_code",
          code_verifier: verifier,
        }),
      });
      if (!tokenRes.ok) throw new Error(`Google token exchange failed: HTTP ${tokenRes.status}`);
      const { access_token: token } = (await tokenRes.json().catch(() => ({}))) as {
        access_token?: unknown;
      };
      if (typeof token !== "string" || !token) {
        throw new Error("Google token exchange returned no access token");
      }

      try {
        const meRes = await fetchImpl("https://openidconnect.googleapis.com/v1/userinfo", {
    signal: AbortSignal.timeout(10_000),
          headers: { authorization: `Bearer ${token}`, accept: "application/json" },
        });
        if (!meRes.ok) throw new Error(`Google userinfo failed: HTTP ${meRes.status}`);
        const me = (await meRes.json().catch(() => null)) as GoogleUserInfo | null;
        if (
          !me ||
          typeof me.email !== "string" ||
          me.email_verified !== true ||
          !canonicalGoogleEmail(me.email)
        ) {
          throw new Error("Google userinfo did not return a verified email address");
        }
        const cleanEmail = me.email.trim().toLowerCase();
        return {
          id: googleEmailAccountId(cleanEmail),
          username: cleanEmail,
          accountCreatedAt: null,
        };
      } finally {
        await fetchImpl("https://oauth2.googleapis.com/revoke", {
    signal: AbortSignal.timeout(10_000),
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token }),
        }).catch(() => undefined);
      }
    },
  };
}
