import type { NextResponse } from "next/server";
import { OAUTH_FLOW_TTL_MS } from "./oauth";
import { oauthCallbackPath } from "./oauth-paths";
import type { Platform } from "./platforms";

/**
 * The cookie that ties an OAuth sign-in to the browser that started it, one per platform. httpOnly;
 * SameSite=Lax so it rides along on the platform's top-level redirect back; scoped to the platform's
 * callback (/api/x for X, /api/oauth/<platform> after it); Secure (with the __Secure- prefix) on https.
 * X's keeps the name it had.
 */
export function flowCookieName(siteUrl: string, platform: Platform): string {
  const name = platform === "x" ? "dots_x_flow" : `dots_${platform}_flow`;
  return siteUrl.startsWith("https://") ? `__Secure-${name}` : name;
}

const flowCookie = (siteUrl: string, platform: Platform) =>
  ({
    httpOnly: true,
    sameSite: "lax",
    secure: siteUrl.startsWith("https://"),
    path: oauthCallbackPath(platform).replace(/\/callback$/, ""),
  }) as const;

export function setFlowCookie(res: NextResponse, siteUrl: string, platform: Platform, token: string): void {
  res.cookies.set(flowCookieName(siteUrl, platform), token, { ...flowCookie(siteUrl, platform), maxAge: OAUTH_FLOW_TTL_MS / 1000 });
}

export function clearFlowCookie(res: NextResponse, siteUrl: string, platform: Platform): void {
  res.cookies.set(flowCookieName(siteUrl, platform), "", { ...flowCookie(siteUrl, platform), maxAge: 0 });
}

/** The claim-session cookie: proof this browser signed in with an account, on any platform, for 30 minutes. */
export function claimCookieName(siteUrl: string): string {
  return siteUrl.startsWith("https://") ? "__Secure-dots_claim" : "dots_claim";
}

/**
 * SameSite=None, like the session cookie, so the Claim tab of the wallet the extension draws on x.com, a
 * frame inside X's page, sees a sign-in done in a tab of its own. Other sites' requests carry it too,
 * which is why proxy.ts refuses them. Secure is required for SameSite=None, and browsers allow it on
 * http://localhost.
 */
export function setClaimCookie(res: NextResponse, siteUrl: string, token: string, maxAgeSeconds: number): void {
  res.cookies.set(claimCookieName(siteUrl), token, {
    httpOnly: true,
    sameSite: "none",
    secure: true,
    path: "/",
    maxAge: maxAgeSeconds,
  });
}

export function clearClaimCookie(res: NextResponse, siteUrl: string): void {
  res.cookies.set(claimCookieName(siteUrl), "", {
    httpOnly: true,
    sameSite: "none",
    secure: true,
    path: "/",
    maxAge: 0,
  });
}
