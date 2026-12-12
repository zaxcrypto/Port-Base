import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { approvalsBody } from "@/lib/approvals";
import { apiError, badRequest, guarded } from "@/lib/http";
import { migrateLegacyPasswordToPin } from "@/lib/payment-pin";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";

const bodySchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPin: z.string().regex(/^\d{6}$/, "PIN must be exactly 6 digits."),
});

/**
 * POST /api/pin/migrate
 * Migrates a legacy Security Password account to a 6-digit Payment PIN and immediately wipes
 * all legacy Security Password hashes from the account.
 */
export async function POST(request: Request) {
  return guarded("pin:migrate", async () => {
    await connection();
    const ipLimit = await limitRequest(`pin-migrate-ip:${clientIp(request.headers)}`, 20, 15 * 60 * 1000);
    if (ipLimit) return ipLimit;
    const user = await requireUser();
    if (user instanceof Response) return user;
    const limited = await limitRequest(`pin-migrate:${user.id}`, 10, 15 * 60 * 1000);
    if (limited) return limited;

    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequest(parsed.error);

    const result = await migrateLegacyPasswordToPin(db(), {
      userId: user.id,
      currentPassword: parsed.data.currentPassword,
      newPin: parsed.data.newPin,
    });
    if (result.ok) return Response.json(approvalsBody(result.status));

    switch (result.reason) {
      case "weak_pin":
        return apiError(400, "PIN_TOO_WEAK", result.message);
      case "already_set":
        return apiError(409, "PIN_ALREADY_SET", result.message);
      case "password_not_set":
        return apiError(409, "PASSWORD_NOT_SET", result.message);
      case "locked": {
        const retryAfter = Math.max(1, Math.ceil((result.lockedUntil.getTime() - Date.now()) / 1000));
        return apiError(429, "PIN_LOCKED", result.message, {
          headers: { "retry-after": String(retryAfter) },
        });
      }
      default:
        return apiError(403, "PASSWORD_INVALID", result.message);
    }
  });
}
