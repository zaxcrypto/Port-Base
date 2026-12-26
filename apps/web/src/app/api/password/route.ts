import { cookies } from "next/headers";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { approvalPasswords } from "@/db/schema";
import { passwordProblem } from "@/lib/password-rules";
import { passwordSetRequest } from "@/lib/api/contract";
import { mockMode, mockSetPassword } from "@/lib/api/mocks";
import { approvalErrorResponse } from "@/lib/approval-errors";
import { approvalsBody, setPassword } from "@/lib/approvals";
import { RESET_SIGN_IN_MS } from "@/lib/approval-password";
import { authEnv } from "@/lib/auth";
import { apiError, badRequest, guarded, mockResponse } from "@/lib/http";
import {
  appLockCookieHeader,
  appLockHintCookieHeader,
  getAppLockPreferences,
  recordAppLockUnlock,
  requireAppLockReadAccess,
  signAppLockCookie,
} from "@/lib/app-lock";
import { requireSignIn } from "@/lib/session";
import { stepUpRp } from "@/lib/step-up";
import { clientIp, limitRequest } from "@/lib/rate-limit";

/**
 * Sets the signed-in user's password, which approves payments and changes beside passkeys (#122).
 * Body: `passwordSetRequest`. Response: `approvalsResponse`.
 */
async function handlePut(request: Request) {
  const mocked = mockMode();
  /**
   * TEMPORARY DUMMY (local dev only, DOTS_API_MOCKS=1): the first password in the dummy setup flow is
   * accepted without an approval, nothing is stored, and the mock session moves to "ready".
   */
  const cookieStore = await cookies();
  const sessionVal = cookieStore.get("fazer_mock_session")?.value;
  if (mocked && (sessionVal === "setup" || sessionVal === "profile")) {
    const parsed = passwordSetRequest.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequest(parsed.error);
    const problem = passwordProblem(parsed.data.password);
    if (problem) return apiError(400, "PASSWORD_TOO_WEAK", problem);
    const response = Response.json({ password: { set: true, lockedUntil: null, resetAfter: null }, passkeys: 0 });
    response.headers.set("Set-Cookie", "fazer_mock_session=ready; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000");
    response.headers.append("Set-Cookie", "fazer_mock_onboarded=1; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000");
    return response;
  }
  const signedIn = mocked ? null : await requireSignIn();
  if (signedIn instanceof Response) return signedIn;
  let bypassedLockForRecovery = false;
  if (signedIn) {
    const ipLimit = await limitRequest(`password-ip:${clientIp(request.headers)}`, 20);
    if (ipLimit) return ipLimit;
    const limited = await limitRequest(`password:${signedIn.user.id}`, 10);
    if (limited) return limited;
    // A locked session may only complete a matured 24h recovery reset (backed by a fresh
    // non-Telegram sign-in <= 15m) so App Lock cannot permanently deadlock password recovery.
    const lockBlock = await requireAppLockReadAccess(db(), request, signedIn.user.id);
    if (lockBlock) {
      const [row] = await db()
        .select({ resetAfter: approvalPasswords.resetAfter })
        .from(approvalPasswords)
        .where(eq(approvalPasswords.userId, signedIn.user.id))
        .limit(1);
      const resetReady = Boolean(row?.resetAfter && row.resetAfter.getTime() <= Date.now());
      const freshSignIn = Date.now() - signedIn.signedInAt.getTime() <= RESET_SIGN_IN_MS;
      if (!resetReady || !freshSignIn) return lockBlock;
      bypassedLockForRecovery = true;
    }
  }

  const parsed = passwordSetRequest.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return badRequest(parsed.error);
  if (mocked || !signedIn) return mockResponse(mockSetPassword(parsed.data));

  const result = await setPassword(db(), {
    userId: signedIn.user.id,
    password: parsed.data.password,
    approval: { passkeyAssertion: parsed.data.passkeyAssertion, password: parsed.data.currentPassword },
    signedInAt: signedIn.signedInAt,
    rp: stepUpRp(authEnv().BETTER_AUTH_URL),
  });
  if (result.ok) {
    if (bypassedLockForRecovery) {
      const now = new Date();
      const [prefs] = await Promise.all([
        getAppLockPreferences(db(), signedIn.user.id),
        recordAppLockUnlock(db(), signedIn.user.id, now),
      ]);
      const expiresAtMs = now.getTime() + prefs.timeoutMinutes * 60_000;
      const cookie = signAppLockCookie(signedIn.user.id, expiresAtMs, now.getTime());
      const headers = new Headers();
      headers.append("set-cookie", appLockCookieHeader(cookie, expiresAtMs));
      headers.append("set-cookie", appLockHintCookieHeader(expiresAtMs));
      return Response.json(approvalsBody(result.status), { headers });
    }
    return Response.json(approvalsBody(result.status));
  }
  switch (result.reason) {
    case "weak":
      return apiError(400, "PASSWORD_TOO_WEAK", result.message);
    case "fresh_sign_in_required":
      return apiError(403, "FRESH_SIGN_IN_REQUIRED", "Sign in with Google again to set your password");
    default:
      return approvalErrorResponse(result, "change");
  }
}

export async function PUT(request: Request) {
  return guarded("password", () => handlePut(request));
}
