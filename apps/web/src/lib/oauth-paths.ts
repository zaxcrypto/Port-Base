import type { Platform } from "./platforms";

/**
 * Where each OAuth platform's sign-ins start and come back. X's callback keeps the address registered
 * with X before other platforms came along; the rest live under /api/oauth/<platform>. Browser-safe.
 */
export function oauthCallbackPath(platform: Platform): string {
  return platform === "x" ? "/api/x/callback" : `/api/oauth/${platform}/callback`;
}

/** The Settings row's "Link" button: the user leaves for the platform's consent screen and comes back to Settings. */
export function linkStartPath(platform: Platform): string {
  return `/api/oauth/${platform}/start`;
}

/** "Sign in with <platform> to claim", coming back to /claim or /claim/<token>. */
export function claimStartPath(platform: Platform, returnPath: string, handle?: string): string {
  const query = new URLSearchParams({ return: returnPath });
  if (handle) query.set("handle", handle.replace(/^@/, "").trim());
  return `/api/oauth/${platform}/claim/start?${query.toString()}`;
}
