import { connection } from "next/server";
import { db } from "@/db/client";
import { revokeOtherSessions } from "@/lib/account-sessions";
import { auth } from "@/lib/auth";
import { apiError, guarded } from "@/lib/http";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";

/** POST /api/account/sessions/revoke-others, logs out every session except the current one. */
export async function POST(request: Request) {
  return guarded("account/sessions:revoke-others", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;

    const limited = await limitRequest(`account-sessions-revoke:${user.id}`, 10);
    if (limited) return limited;

    const session = await auth().api.getSession({ headers: request.headers });
    const currentId = session?.session?.id;
    if (!currentId) return apiError(401, "UNAUTHORIZED", "Sign in to continue");

    const revoked = await revokeOtherSessions(db(), user.id, currentId);
    return Response.json({ revoked });
  });
}
