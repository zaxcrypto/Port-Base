import { toNextJsHandler } from "better-auth/next-js";
import { cookies } from "next/headers";
import { ensureDbWarm } from "@/db/client";
import { MOCK, mockMode, resetDynamicMockWallet } from "@/lib/api/mocks";
import { auth } from "@/lib/auth";
import { apiError, mockResponse } from "@/lib/http";
import { log } from "@/lib/log";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { isTransient } from "@/lib/upstream";

/** Better Auth endpoints: Google sign-in, its callback, session and sign-out. */
const handler = () => toNextJsHandler(auth());

async function runAuthHandler(method: "GET" | "POST", request: Request): Promise<Response> {
  const pathname = new URL(request.url).pathname;
  const ipLimited = await limitRequest(
    `auth-all:${method}:${clientIp(request.headers)}`,
    method === "POST" ? 60 : 180,
  );
  if (ipLimited) return ipLimited;
  await ensureDbWarm();
  try {
    const res = method === "GET" ? await handler().GET(request) : await handler().POST(request);
    if (res.status >= 500) {
      log.error("Better Auth returned server error", { method, pathname, status: res.status });
    }
    return res;
  } catch (err) {
    const transient = isTransient(err);
    log.error("Better Auth handler threw", {
      method,
      pathname,
      transient,
      error: err instanceof Error ? err.message : String(err),
    });
    return apiError(
      transient ? 503 : 500,
      transient ? "SERVICE_UNAVAILABLE" : "INTERNAL",
      transient ? "Sign-in is temporarily busy. Please try again." : "Sign-in failed. Please try again.",
    );
  }
}

export async function GET(request: Request) {
  // Local test data answers the passkey list Settings shows; Better Auth itself needs a database.
  if (mockMode() && new URL(request.url).pathname === "/api/auth/passkey/list-user-passkeys") {
    return mockResponse({ status: 200, body: MOCK.passkeys });
  }
  return runAuthHandler("GET", request);
}

export async function POST(request: Request) {
  const url = new URL(request.url);

  /**
   * NOTE FOR AGENTS & CONTRIBUTORS:
   * TEMPORARY DUMMY GOOGLE SIGN-IN & LOGOUT HANDLER FOR LOCAL DEVELOPMENT:
   * When in mock mode, intercept Better Auth's social sign-in and sign-out routes so that
   * local UI development does not fail with "Couldn't start Google sign-in" or require live Google OAuth keys.
   * - Social sign-in sets `fazer_mock_session` to `setup` on a first-ever sign-in, or `ready` when this
   *   browser already carries the `fazer_mock_onboarded` completion marker
   * - Sign-out clears `fazer_mock_session` but keeps the onboarded marker
   */
  if (mockMode()) {
    if (url.pathname === "/api/auth/sign-in/social") {
      const newWallet = resetDynamicMockWallet();
      const body = (await request.json().catch(() => ({}))) as { callbackURL?: string };
      const next = body.callbackURL || "/wallet";
      const response = Response.json({ url: next, status: true });
      // TEMPORARY DUMMY: a first-ever sign-in starts the existing /setup flow (wallet, password,
      // passkey). Once onboarding completes, the pin/password/profile routes stamp
      // `fazer_mock_onboarded`, which sign-out deliberately keeps: later sign-ins on this browser
      // skip straight to the wallet so local UI iteration stays fast. Clearing cookies (or using a
      // fresh browser profile) brings back the full setup flow for onboarding testing.
      const onboarded = (await cookies()).get("fazer_mock_onboarded")?.value === "1";
      response.headers.append(
        "Set-Cookie",
        `fazer_mock_session=${onboarded ? "ready" : "setup"}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`
      );
      response.headers.append(
        "Set-Cookie",
        `fazer_mock_wallet=${newWallet}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`
      );
      return response;
    }

    if (url.pathname === "/api/auth/sign-out") {
      resetDynamicMockWallet();
      const response = Response.json({ success: true });
      response.headers.append(
        "Set-Cookie",
        "fazer_mock_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT"
      );
      response.headers.append(
        "Set-Cookie",
        "fazer_mock_wallet=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT"
      );
      response.headers.append(
        "Set-Cookie",
        "better-auth.session_token=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT"
      );
      return response;
    }
  }

  return runAuthHandler("POST", request);
}
