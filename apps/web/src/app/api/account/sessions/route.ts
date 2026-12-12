import { connection } from "next/server";
import { db } from "@/db/client";
import { listActiveSessions } from "@/lib/account-sessions";
import { auth } from "@/lib/auth";
import { guarded } from "@/lib/http";
import { deviceLabel } from "@/features/profile/device-label";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";

/**
 * GET /api/account/sessions, the signed-in user's active sessions for device management.
 * Never returns session tokens or full IP addresses.
 */
export async function GET(request: Request) {
  return guarded("account/sessions:get", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;

    const limited = await limitRequest(`account-sessions:${user.id}`, 60);
    if (limited) return limited;

    const session = await auth().api.getSession({ headers: request.headers });
    const currentId = session?.session?.id ?? null;

    const rows = await listActiveSessions(db(), user.id);
    const items = rows
      .map((row) => ({
        id: row.id,
        ...deviceLabel(row.userAgent),
        createdAt: row.createdAt.toISOString(),
        lastActiveAt: row.lastActiveAt.toISOString(),
        current: row.id === currentId,
      }))
      .sort((a, b) => {
        if (a.current !== b.current) return a.current ? -1 : 1;
        return b.lastActiveAt.localeCompare(a.lastActiveAt);
      });

    return Response.json({ sessions: items });
  });
}
