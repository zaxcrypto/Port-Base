import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/db/client";
import { claimReturnPath, LINK_RETURN_PATH } from "./api/contract";
import { mockMode, setMockClaimPlatform } from "./api/mocks";
import { authEnv } from "./auth";
import { CLAIM_SESSION_TTL_MS } from "./claim-sessions";
import { clearFlowCookie, flowCookieName, setClaimCookie, setFlowCookie } from "./cookies";
import { apiError } from "./http";
import { log } from "./log";
import { consumeOAuthFlow, finishOAuthClaim, finishOAuthLink, LINK_RETURN_PATHS, oauthPurposeFromState, startOAuthFlow, type OAuthProvider } from "./oauth";
import { oauthProvider } from "./platform-services";
import { type Platform } from "./platforms";
import { clientIp, limitRequest } from "./rate-limit";
import { currentUser, requireUser } from "./session";

/**
 * The three routes of an OAuth sign-in, the same for every OAuth platform (oauth.ts has the rules):
 * start a link, start a claim, and the callback the platform sends people back to. The redirects always
 * go to a fixed page, never to a URL from the request.
 */

const notOAuth = () => apiError(404, "NOT_FOUND", "That platform doesn't sign in this way");

/**
 * The platform's OAuth sign-in, null where the platform has none, or
 * "unavailable" while this server doesn't have the platform's app settings: people are then sent back
 * with `?<platform>_error=unavailable` rather than to an error page.
 */
function providerFor(platform: Platform): OAuthProvider | null | "unavailable" {
  try {
    return oauthProvider(platform);
  } catch (error) {
    log.error("OAuth sign-in isn't set up", { platform, error: error instanceof Error ? error.message : String(error) });
    return "unavailable";
  }
}

/** Back to `path` on this site with `?<platform>_error=unavailable`. */
function unavailable(platform: Platform, path: string): Response {
  const target = new URL(path, authEnv().BETTER_AUTH_URL);
  target.searchParams.set(`${platform}_error`, "unavailable");
  return NextResponse.redirect(target);
}

/** GET /api/oauth/[platform]/start: a "Connect" row for a signed-in user. Needs a Google session. */
export async function startLink(platform: Platform, returnPath?: string | null): Promise<Response> {
  // Users start linking from the settings page or the claim surface's accounts sheet; sending them
  // back where they started keeps the flow coherent. Anything outside those surfaces falls back to settings.
  const validReturn = returnPath && LINK_RETURN_PATHS.test(returnPath) ? returnPath : LINK_RETURN_PATH;
  if (mockMode()) return NextResponse.redirect(new URL(`${validReturn}?${platform}=linked`, "http://localhost:3000"));
  const provider = providerFor(platform);
  if (!provider) return notOAuth();
  if (provider === "unavailable") return unavailable(platform, validReturn);

  const user = await requireUser();
  if (user instanceof Response) return user;
  const limited = await limitRequest(`${platform}-start:${user.id}`, 20);
  if (limited) return limited;

  const site = authEnv().BETTER_AUTH_URL;
  const { flowToken, authorizeUrl } = await startOAuthFlow(db(), { platform, provider, purpose: "link", userId: user.id, returnPath: validReturn });
  const res = NextResponse.redirect(authorizeUrl);
  setFlowCookie(res, site, platform, flowToken);
  return res;
}

/** GET /api/oauth/[platform]/claim/start?return=/claim[/<token>]: no Fazer account needed. */
export async function startClaim(request: NextRequest, platform: Platform): Promise<Response> {
  const returnPath = request.nextUrl.searchParams.get("return") ?? "/claim";
  const handle = request.nextUrl.searchParams.get("handle");
  if (mockMode()) {
    setMockClaimPlatform(platform, handle);
    const validReturn = claimReturnPath.safeParse(returnPath).success ? returnPath : "/claim";
    const res = NextResponse.redirect(new URL(`${validReturn}?${platform}=verified`, request.nextUrl.origin));
    res.cookies.set("fazer_mock_claim_platform", platform, { path: "/", httpOnly: true, sameSite: "lax" });
    if (handle) {
      res.cookies.set("fazer_mock_claim_handle", handle.replace(/^@/, "").trim(), { path: "/", httpOnly: true, sameSite: "lax" });
    }
    return res;
  }
  const provider = providerFor(platform);
  if (!provider) return notOAuth();
  if (provider === "unavailable") return unavailable(platform, claimReturnPath.safeParse(returnPath).success ? returnPath : "/claim");
  const limited = await limitRequest(`${platform}-claim-start:${clientIp(request.headers)}`, 20);
  if (limited) return limited;

  let started: Awaited<ReturnType<typeof startOAuthFlow>>;
  try {
    started = await startOAuthFlow(db(), { platform, provider, purpose: "claim", returnPath });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Claim flows return only")) {
      return apiError(400, "BAD_REQUEST", "Invalid return path");
    }
    throw error;
  }
  const res = NextResponse.redirect(started.authorizeUrl);
  setFlowCookie(res, authEnv().BETTER_AUTH_URL, platform, started.flowToken);
  return res;
}

/**
 * The platform sends people back here after its consent screen, for linking and for claiming alike. The
 * state's prefix picks which; the sign-in is then used up atomically for that platform and purpose, and
 * checked in full.
 */
export async function callback(request: NextRequest, platform: Platform): Promise<Response> {
  const ipLimited = await limitRequest(`oauth-callback-ip:${clientIp(request.headers)}`, 30);
  if (ipLimited) return ipLimited;
  const query = request.nextUrl.searchParams;
  const state = query.get("state");
  const provider = providerFor(platform);
  if (!provider) return notOAuth();
  if (provider === "unavailable") return unavailable(platform, oauthPurposeFromState(state) === "link" ? LINK_RETURN_PATH : "/claim");
  const site = authEnv().BETTER_AUTH_URL;
  const now = new Date();
  const flowToken = request.cookies.get(flowCookieName(site, platform))?.value;
  const answer = { code: query.get("code") ?? query.get("tgAuthResult"), error: query.get("error") };

  if (oauthPurposeFromState(state) === "link") {
    const link = await consumeOAuthFlow(db(), { platform, flowToken, state, purpose: "link", now });
    const user = await currentUser();
    const result = link.ok ? await finishOAuthLink(db(), link.flow, { ...answer, sessionUserId: user?.id, provider }) : link;
    const flowReturn = link.ok && link.flow.returnPath && LINK_RETURN_PATHS.test(link.flow.returnPath) ? link.flow.returnPath : LINK_RETURN_PATH;
    const target = new URL(flowReturn, site);
    if (result.ok) target.searchParams.set(platform, "linked");
    else target.searchParams.set(`${platform}_error`, result.reason);
    const res = NextResponse.redirect(target);
    clearFlowCookie(res, site, platform);
    return res;
  }

  const claim = await consumeOAuthFlow(db(), { platform, flowToken, state, purpose: "claim", now });
  const result = claim.ok ? await finishOAuthClaim(db(), claim.flow, { ...answer, provider, now }) : claim;
  const target = new URL(result.ok ? result.returnPath : "/claim", site);
  if (result.ok) target.searchParams.set(platform, "verified");
  else target.searchParams.set(`${platform}_error`, result.reason);
  const res = NextResponse.redirect(target);
  clearFlowCookie(res, site, platform);
  if (result.ok) setClaimCookie(res, site, result.sessionToken, CLAIM_SESSION_TTL_MS / 1000);
  return res;
}
