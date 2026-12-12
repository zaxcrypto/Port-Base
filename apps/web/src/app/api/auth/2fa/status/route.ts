export const maxDuration = 10;

import { connection } from "next/server";
import { db } from "@/db/client";
import { guarded } from "@/lib/http";
import { getMfaStatus } from "@/lib/mfa";
import { requireUser } from "@/lib/session";
import { limitRequest } from "@/lib/rate-limit";

/** GET /api/auth/2fa/status, returns current user's 2FA configuration status. */
export async function GET() {
  return guarded("auth/2fa/status", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;
    const rateLimitedUser = await limitRequest(`mfa-status:${user.id}`, 120);
    if (rateLimitedUser) return rateLimitedUser;
    const status = await getMfaStatus(db(), user.id);
    return Response.json({
      enabled: status.enabled,
      totpConfigured: status.totpConfigured,
      hasPasskey: status.hasPasskey,
      passkeyCount: status.passkeyCount,
      hasPin: status.hasPin,
      hasSecurityPassword: status.hasSecurityPassword,
      preferredMethod: status.preferredMethod,
      requireInternal2fa: status.requireInternal2fa,
      recoveryCodesRemaining: status.recoveryCodesRemaining,
      lockedUntil: status.lockedUntil?.toISOString() ?? null,
    });
  });
}
