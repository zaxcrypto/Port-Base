import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { apiError, badRequest, guarded } from "@/lib/http";
import { verifyCurrentPin } from "@/lib/payment-pin";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { refreshSessionFreshness, requireSession } from "@/lib/session";

const bodySchema = z.object({
  pin: z.string().regex(/^\d{6}$/, "PIN must be exactly 6 digits."),
});

/** POST /api/pin/verify - Verifies the user's current 6-digit Payment PIN (e.g. step 1 of Change PIN). */
export async function POST(request: Request) {
  return guarded("pin:verify", async () => {
    await connection();
    const [ipLimit, authSession, rawBody] = await Promise.all([
      limitRequest(`pin-verify-ip:${clientIp(request.headers)}`, 30, 15 * 60 * 1000),
      requireSession(),
      request.json().catch(() => null),
    ]);
    if (ipLimit) return ipLimit;
    if (authSession instanceof Response) return authSession;
    const user = authSession.user;
    const limited = await limitRequest(`pin-verify:${user.id}`, 15, 15 * 60 * 1000);
    if (limited) return limited;

    const parsed = bodySchema.safeParse(rawBody);
    if (!parsed.success) return badRequest(parsed.error);

    const result = await verifyCurrentPin(db(), { userId: user.id, pin: parsed.data.pin });
    if (result.ok) {
      await refreshSessionFreshness(db(), authSession.session.id);
      return Response.json({ verified: true });
    }

    if (result.reason === "locked" && result.lockedUntil) {
      const retryAfter = Math.max(1, Math.ceil((result.lockedUntil.getTime() - Date.now()) / 1000));
      return apiError(429, "PIN_LOCKED", result.message, {
        headers: { "retry-after": String(retryAfter) },
      });
    }
    if (result.reason === "pin_not_set") {
      return apiError(409, "PIN_NOT_SET", result.message);
    }
    return apiError(403, "PIN_INVALID", result.message);
  });
}
