import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { approvalsBody } from "@/lib/approvals";
import { authEnv } from "@/lib/auth";
import { apiError, badRequest, guarded } from "@/lib/http";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { completePinReset, sendPinResetOtpEmail, userHasPasskey } from "@/lib/payment-pin";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";
import { stepUpRp } from "@/lib/step-up";

const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("send-otp") }),
  z.object({
    action: z.literal("complete"),
    newPin: z.string().regex(/^\d{6}$/, "PIN must be exactly 6 digits."),
    otp: z.string().regex(/^\d{6}$/).optional(),
    passkeyAssertion: z.string().min(1).optional(),
  }),
]);

/**
 * POST /api/pin/reset
 * - `{ action: "send-otp" }`: emails a single-use 6-digit PIN reset code to the user's verified email.
 * - `{ action: "complete", newPin, otp | passkeyAssertion }`: verifies Passkey or Email OTP and sets the new 6-digit PIN.
 */
export async function POST(request: Request) {
  return guarded("pin:reset", async () => {
    await connection();
    const ipLimit = await limitRequest(`pin-reset-ip:${clientIp(request.headers)}`, 20, 15 * 60 * 1000);
    if (ipLimit) return ipLimit;
    const user = await requireUser();
    if (user instanceof Response) return user;

    // Resetting the Payment PIN rewrites the credential every outbound approval depends on,
    // and the flow is only reachable from inside the gated settings UI: a locked session must
    // not drive it directly either.
    const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
    if (lockBlock) return lockBlock;

    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequest(parsed.error);

    if (parsed.data.action === "send-otp") {
      const limited = await limitRequest(`pin-reset-send:${user.id}`, 5, 10 * 60 * 1000);
      if (limited) return limited;
      if (await userHasPasskey(db(), user.id)) {
        return apiError(409, "PASSKEY_REQUIRED", "A passkey is enrolled on this account. Verify with your passkey to reset the PIN.");
      }
      await sendPinResetOtpEmail(db(), { userId: user.id, email: user.email });
      return Response.json({ sent: true });
    }

    const limited = await limitRequest(`pin-reset-complete:${user.id}`, 10, 15 * 60 * 1000);
    if (limited) return limited;

    if (!parsed.data.otp && !parsed.data.passkeyAssertion) {
      return apiError(400, "BAD_REQUEST", "Provide a verification code or passkey approval.");
    }

    const result = await completePinReset(db(), {
      userId: user.id,
      email: user.email,
      newPin: parsed.data.newPin,
      otp: parsed.data.otp,
      passkeyAssertion: parsed.data.passkeyAssertion,
      rp: stepUpRp(authEnv().BETTER_AUTH_URL),
    });
    if (result.ok) return Response.json(approvalsBody(result.status));

    switch (result.reason) {
      case "weak_pin":
        return apiError(400, "PIN_TOO_WEAK", result.message);
      default:
        return apiError(403, "VERIFICATION_FAILED", result.message);
    }
  });
}
