import { db } from "@/db/client";
import { orLinked, type AccountLookup } from "./account-lookup";
import { authEnv } from "./auth";
import { discordAppEnv, discordBotToken, discordOAuthProvider } from "./discord";
import { googleOAuthEnv, googleOAuthProvider, lookupGoogleAccount } from "./google";
import {
  consumeTelegramWidgetProof,
  isPayableTelegramUserId,
  normalizeTelegramUsername,
  TELEGRAM_USER_ID_PATTERN,
  telegramBotToken,
  telegramBotUsername,
  telegramLoginEnv,
  telegramOAuthProvider,
  telegramUsernameAccountId,
  telegramWidgetOAuthProvider,
  unseenTelegramProfile,
} from "./telegram";
import { githubEnv, githubOAuthProvider } from "./github";
import type { OAuthProvider } from "./oauth";
import { oauthCallbackPath } from "./oauth-paths";
import type { Platform } from "./platforms";
import {
  linkedAccountProfile,
  TELEGRAM_USERNAME_DIRECT_FRESHNESS_MS,
  telegramIdentitiesByUsername,
} from "./recipients";
import { discordLookup, farcasterLookup, githubLookup, telegramLookup, xLookup } from "./services";
import { xBearerToken, xEnv, xOAuthProvider } from "./x";

/**
 * The server's side of each platform (platforms.ts has what the browser needs too): how to look someone
 * up, and how they sign in. Each is an exhaustive switch, so a new platform fails to compile until it has
 * both.
 */

/**
 * Username (or Discord or Telegram user ID) to account, for the send preview (cached briefly) and the send
 * route (`fresh`, never cached). Someone Telegram's bot hasn't met is found by the account they linked to
 * Fazer, if they did, and otherwise as an `unverifiedProfile` placeholder over the numeric ID, so senders
 * can still pay them and they can still prove it later. A Telegram @username resolves to its linked Fazer
 * identity only when exactly one active link holds it; otherwise the payment escrows to the username's
 * pseudo account ID under the username-bound protection rules. Outages stay fail-closed.
 */
export async function lookupAccount(platform: Platform, handle: string, opts?: { fresh?: boolean }): Promise<AccountLookup> {
  switch (platform) {
    case "x":
      return xLookup()(handle, opts);
    case "farcaster":
      return farcasterLookup()(handle, opts);
    case "github":
      return githubLookup()(handle, opts);
    case "discord":
      return discordLookup()(handle, opts);
    case "telegram": {
      if (TELEGRAM_USER_ID_PATTERN.test(handle)) {
        // Telegram's service account (777000) and the bot itself can never claim, so nothing may be escrowed to them.
        if (!isPayableTelegramUserId(handle, telegramBotToken())) return { ok: false, reason: "not_found" };
        const result = await orLinked(await telegramLookup()(handle, opts), () => linkedAccountProfile(db(), "telegram", handle));
        if (!result.ok && result.reason === "not_found" && result.unseen) {
          return { ok: true, user: unseenTelegramProfile(handle) };
        }
        return result;
      }
      // The Bot API can't look anyone up by username; the only verified mapping is a recent Telegram
      // sign-in on Fazer (within 24h). Stale, missing, or ambiguous matches route to username-bound
      // escrow, which enforces claim password + private payment + 24h refund timer (#126).
      const u = normalizeTelegramUsername(handle);
      if (!u || u === telegramBotUsername()?.toLowerCase()) return { ok: false, reason: "not_found" };
      const rows = await telegramIdentitiesByUsername(db(), u, {
        maxAgeMs: TELEGRAM_USERNAME_DIRECT_FRESHNESS_MS,
      });
      const accountIds = new Set(rows.map((r) => r.accountId));
      if (accountIds.size === 1) {
        const row = rows[0];
        return { ok: true, user: { handle: row.username, userId: row.accountId, name: `@${row.username}`, avatarUrl: null } };
      }
      return {
        ok: true,
        user: {
          handle: u,
          userId: telegramUsernameAccountId(u),
          name: `@${u}`,
          avatarUrl: null,
          unverifiedProfile: true,
          usernameBound: true,
        },
      };
    }
    case "google":
      return lookupGoogleAccount(db(), handle);
  }
}

/** The platform's OAuth sign-in, or null where the platform has none. */
export function oauthProvider(platform: Platform): OAuthProvider | null {
  switch (platform) {
    case "x":
      return xOAuthProvider();
    case "farcaster":
      return null;
    case "github":
      return githubOAuthProvider({ env: githubEnv(), redirectUri: callbackUrl("github") });
    case "discord":
      return discordOAuthProvider({ env: discordAppEnv(), redirectUri: callbackUrl("discord") });
    case "telegram": {
      const botToken = telegramBotToken();
      const loginEnv = process.env.TELEGRAM_CLIENT_ID && process.env.TELEGRAM_CLIENT_SECRET
        ? (() => {
            try {
              return telegramLoginEnv();
            } catch {
              return null;
            }
          })()
        : null;
      // Use standard Login Widget HMAC-SHA256 auth whenever TELEGRAM_CLIENT_SECRET isn't a distinct OIDC secret.
      if (!loginEnv || loginEnv.TELEGRAM_CLIENT_SECRET === botToken) {
        return telegramWidgetOAuthProvider({
          botToken,
          site: authEnv().BETTER_AUTH_URL,
          consumeProof: (digest, expiresAt) => consumeTelegramWidgetProof(db(), { digest, expiresAt }),
        });
      }
      return telegramOAuthProvider({ env: loginEnv, redirectUri: callbackUrl("telegram") });
    }
    case "google":
      return googleOAuthProvider({ env: googleOAuthEnv(), redirectUri: callbackUrl("google") });
  }
}

/**
 * Verifies that the server holds the credentials needed to prove ownership and claim on `platform`,
 * so `/api/send` never locks funds in `DotsPayEscrow` on a server where recipients couldn't claim.
 */
export function isPlatformClaimConfigured(
  platform: Platform,
  env: Record<string, string | undefined> = process.env,
): boolean {
  try {
    switch (platform) {
      case "x":
        xEnv(env);
        xBearerToken(env);
        return true;
      case "farcaster":
        // Sunset: no claim path exists for Farcaster anymore, so it can never be "configured".
        return false;
      case "github":
        githubEnv(env);
        return true;
      case "discord":
        discordAppEnv(env);
        discordBotToken(env);
        return true;
      case "telegram":
        telegramBotToken(env);
        return true;
      case "google":
        googleOAuthEnv(env);
        return true;
    }
  } catch {
    return false;
  }
}

/** The callback registered with the platform, on this site. */
function callbackUrl(platform: Platform): string {
  return new URL(oauthCallbackPath(platform), authEnv().BETTER_AUTH_URL).toString();
}
