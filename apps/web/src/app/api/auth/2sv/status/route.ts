import { connection } from "next/server";
import { db } from "@/db/client";
import { guarded } from "@/lib/http";
import { limitRequest } from "@/lib/rate-limit";
import { requireAuthSessionAllowUnverifiedMfa } from "@/lib/session";
import { getTwoStepStatus } from "@/lib/two-step";

/**
 * GET /api/auth/2sv/status
 * Safe Two-Step Verification status for the settings UI and the login gate. Readable even while the
 * session is 2SV-pending (it exposes nothing beyond what `/api/me`'s gate response already does:
 * the public hint and the bound Telegram username, never identifiers or secrets).
 */
export async function GET() {
  return guarded("auth/2sv/status:get", async () => {
    await connection();
    const authSession = await requireAuthSessionAllowUnverifiedMfa();
    if (authSession instanceof Response) return authSession;

    const limited = await limitRequest(`2sv-status:${authSession.user.id}`, 60);
    if (limited) return limited;

    const status = await getTwoStepStatus(db(), authSession.user.id);
    return Response.json({
      enabled: status.enabled,
      hint: status.hint,
      telegramUsername: status.telegramUsername,
      telegramLinked: status.telegramUserId !== null,
      hasRecoveryCode: status.hasRecoveryCode,
      lockedUntil: status.lockedUntil?.toISOString() ?? null,
    });
  });
}
