import { cookies } from "next/headers";
import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { mockMode } from "@/lib/api/mocks";
import {
  appLockCookieHeader,
  appLockHintCookieHeader,
  getAppLockPreferences,
  recordAppLockUnlock,
  requireAppLockReadAccess,
  signAppLockCookie,
} from "@/lib/app-lock";
import { approvalsBody } from "@/lib/approvals";
import { apiError, badRequest, guarded } from "@/lib/http";
import { changePin, setInitialPin, type PinMutationResult } from "@/lib/payment-pin";
import { pinProblem } from "@/lib/pin-rules";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { requireSignIn, requireUserAllowingSetup } from "@/lib/session";
import { requireBetaAccess } from "@/lib/beta-access";

const setPinSchema = z.object({
  pin: z.string().regex(/^\d{6}$/, "PIN must be exactly 6 digits."),
});

const changePinSchema = z.object({
  currentPin: z.string().regex(/^\d{6}$/, "Current PIN must be 6 digits."),
  newPin: z.string().regex(/^\d{6}$/, "New PIN must be 6 digits."),
});

function pinMutationErrorResponse(result: Extract<PinMutationResult, { ok: false }>): Response {
  switch (result.reason) {
    case "weak_pin":
      return apiError(400, "PIN_TOO_WEAK", result.message);
    case "same_pin":
      return apiError(400, "PIN_UNCHANGED", result.message);
    case "already_set":
      return apiError(409, "PIN_ALREADY_SET", result.message);
    case "pin_not_set":
    case "password_not_set":
      return apiError(409, "PIN_NOT_SET", result.message);
    case "fresh_sign_in_required":
      return apiError(403, "FRESH_SIGN_IN_REQUIRED", result.message);
    case "locked": {
      const retryAfter = Math.max(1, Math.ceil((result.lockedUntil.getTime() - Date.now()) / 1000));
      return apiError(429, "PIN_LOCKED", result.message, {
        headers: { "retry-after": String(retryAfter) },
      });
    }
    case "invalid_current":
      return apiError(403, "PIN_INVALID", result.message);
    case "invalid_verification":
      return apiError(403, "VERIFICATION_FAILED", result.message);
  }
}

/** POST /api/pin - Set initial 6-digit Payment PIN during onboarding. */
export async function POST(request: Request) {
  return guarded("pin:set", async () => {
    await connection();
    if (mockMode()) {
      const cookieStore = await cookies();
      const sessionVal = cookieStore.get("fazer_mock_session")?.value;
      const parsed = setPinSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return badRequest(parsed.error);
      const problem = pinProblem(parsed.data.pin);
      if (problem) return apiError(400, "PIN_TOO_WEAK", problem);
      const response = Response.json({
        password: { set: true, kind: "pin", lockedUntil: null, resetAfter: null },
        pin: true,
        passkeys: 0,
      });
      if (sessionVal === "setup" || sessionVal === "profile") {
        response.headers.set("Set-Cookie", "fazer_mock_session=ready; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000");
      }
      return response;
    }

    const ipLimit = await limitRequest(`pin-set-ip:${clientIp(request.headers)}`, 20, 15 * 60 * 1000);
    if (ipLimit) return ipLimit;

    const signedIn = await requireSignIn();
    if (signedIn instanceof Response) return signedIn;
    // The initial PIN is onboarding step 2: the beta gate closes it until an invite code passes.
    const betaBlock = await requireBetaAccess(db(), signedIn.user);
    if (betaBlock) return betaBlock;
    const limited = await limitRequest(`pin-set:${signedIn.user.id}`, 10, 15 * 60 * 1000);
    if (limited) return limited;

    const parsed = setPinSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequest(parsed.error);

    // Setting the first PIN mints an unlock cookie below, so it must never be reachable from a
    // locked session: a passkey/TOTP-only account with App Lock on would otherwise skip its own
    // verification just by "creating" a PIN. Methodless (onboarding) accounts are not armed and pass.
    const lockBlock = await requireAppLockReadAccess(db(), request, signedIn.user.id);
    if (lockBlock) return lockBlock;

    const result = await setInitialPin(db(), {
      userId: signedIn.user.id,
      pin: parsed.data.pin,
      signedInAt: signedIn.signedInAt,
    });
    if (!result.ok) return pinMutationErrorResponse(result);
    // Creating the PIN proves knowledge of it in this exact session, so issue the same signed
    // unlock cookie a successful verify would - otherwise a brand-new user lands on /home and is
    // immediately asked to re-enter the PIN they typed seconds ago.
    const now = new Date();
    const [prefs] = await Promise.all([
      getAppLockPreferences(db(), signedIn.user.id),
      recordAppLockUnlock(db(), signedIn.user.id, now),
    ]);
    const expiresAtMs = now.getTime() + prefs.timeoutMinutes * 60_000;
    const unlockCookie = signAppLockCookie(signedIn.user.id, expiresAtMs, now.getTime());
    const headers = new Headers();
    headers.append("set-cookie", appLockCookieHeader(unlockCookie, expiresAtMs));
    headers.append("set-cookie", appLockHintCookieHeader(expiresAtMs));
    return Response.json(approvalsBody(result.status), { headers });
  });
}

/** PUT /api/pin - Change existing 6-digit Payment PIN (requires current PIN). */
export async function PUT(request: Request) {
  return guarded("pin:change", async () => {
    await connection();
    const ipLimit = await limitRequest(`pin-change-ip:${clientIp(request.headers)}`, 20, 15 * 60 * 1000);
    if (ipLimit) return ipLimit;
    const user = await requireUserAllowingSetup();
    if (user instanceof Response) return user;
    const limited = await limitRequest(`pin-change:${user.id}`, 10, 15 * 60 * 1000);
    if (limited) return limited;

    const parsed = changePinSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequest(parsed.error);

    const result = await changePin(db(), {
      userId: user.id,
      currentPin: parsed.data.currentPin,
      newPin: parsed.data.newPin,
    });
    if (!result.ok) return pinMutationErrorResponse(result);
    return Response.json(approvalsBody(result.status));
  });
}
