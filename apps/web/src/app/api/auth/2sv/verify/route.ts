import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { badRequest, guarded } from "@/lib/http";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { requireAuthSessionAllowUnverifiedMfa } from "@/lib/session";
import { markSessionTwoStepVerified, twoStepVerifyErrorResponse, verifyTwoStepLoginPassword } from "@/lib/two-step";

const bodySchema = z.object({
  password: z.string().min(1).max(128),
});

/**
 * POST /api/auth/2sv/verify
 * The login gate: checks the Two-Step Verification login password and marks the session
 * `twoStepVerified`. Reachable while the session is 2SV-pending (that is its whole point); five wrong
 * guesses lock verification for 15 minutes. Nothing else - not email OTP, not Google Authenticator -
 * can pass this gate.
 */
export async function POST(request: Request) {
  return guarded("auth/2sv/verify", async () => {
    await connection();
    const authSession = await requireAuthSessionAllowUnverifiedMfa();
    if (authSession instanceof Response) return authSession;

    const ip = clientIp(request.headers);
    const ipLimit = await limitRequest(`2sv-verify-ip:${ip}`, 20, 15 * 60 * 1000);
    if (ipLimit) return ipLimit;
    const userLimit = await limitRequest(`2sv-verify:${authSession.user.id}`, 15, 15 * 60 * 1000);
    if (userLimit) return userLimit;

    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequest(parsed.error);

    const result = await verifyTwoStepLoginPassword(db(), {
      userId: authSession.user.id,
      password: parsed.data.password,
    });
    if (!result.ok) return twoStepVerifyErrorResponse(result);

    await markSessionTwoStepVerified(db(), authSession.session.id);
    return Response.json({ verified: true });
  });
}
