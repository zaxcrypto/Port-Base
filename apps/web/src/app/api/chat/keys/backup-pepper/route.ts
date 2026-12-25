import { connection } from "next/server";
import { db } from "@/db/client";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { userBackupPepper } from "@/lib/chat-backup-pepper";
import { apiError, guarded } from "@/lib/http";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";

/**
 * POST /api/chat/keys/backup-pepper
 * Returns the caller's per-user backup pepper - HMAC(server secret, userId), never the raw secret -
 * for wrapping or unwrapping v2 E2EE key backups. Hard rate-limited: this endpoint is the only
 * oracle an attacker with the database could use to test PIN guesses online, so the budget is small
 * enough that even a 4-digit PIN space stays out of reach.
 */
export async function POST(request?: Request) {
  return guarded("chat/keys/backup-pepper:post", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;

    if (request) {
      const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
      if (lockBlock) return lockBlock;
    }

    const limited = await limitRequest(`chat-backup-pepper:${user.id}`, 10, 60 * 60_000);
    if (limited) return limited;

    const pepper = userBackupPepper(user.id);
    if (!pepper) {
      return apiError(503, "SERVICE_UNAVAILABLE", "Chat backup hardening is not configured on this deployment yet");
    }
    return Response.json({ ok: true, pepper });
  });
}
