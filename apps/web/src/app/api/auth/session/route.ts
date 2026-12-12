import { connection } from "next/server";
import { db } from "@/db/client";
import { getMfaMethods } from "@/lib/mfa";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { requireAuthSessionAllowUnverifiedMfa } from "@/lib/session";

/**
 * GET /api/auth/session
 * Minimal safe authentication & MFA lock status. Allowed even while `mfa_verified === false`
 * so the login lock gate knows which verification methods are enrolled without leaking PII.
 */
export async function GET(request: Request) {
  await connection();
  const ipLimited = await limitRequest(`auth-session-ip:${clientIp(request.headers)}`, 120);
  if (ipLimited) return ipLimited;
  const authSession = await requireAuthSessionAllowUnverifiedMfa();
  if (authSession instanceof Response) {
    return Response.json({ authenticated: false, mfaRequired: false, twoStepRequired: false });
  }
  const mfaRequired = (authSession.session as { mfaVerified?: boolean }).mfaVerified === false;
  const twoStepRequired = (authSession.session as { twoStepVerified?: boolean }).twoStepVerified === false;
  if (mfaRequired) {
    const methods = await getMfaMethods(db(), authSession.user.id);
    return Response.json({
      authenticated: true,
      mfaRequired: true,
      twoStepRequired,
      methods,
    });
  }
  return Response.json({
    authenticated: true,
    mfaRequired: false,
    twoStepRequired,
  });
}
