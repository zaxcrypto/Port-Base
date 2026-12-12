import { connection } from "next/server";
import { db } from "@/db/client";
import { deleteAccountSession } from "@/lib/account-sessions";
import { auth } from "@/lib/auth";
import { apiError, guarded } from "@/lib/http";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";

/** DELETE /api/account/sessions/[id], revokes one of the user's other sessions. */
export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  return guarded("account/sessions:delete", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;

    const limited = await limitRequest(`account-sessions-del:${user.id}`, 30);
    if (limited) return limited;

    const { id } = await context.params;
    if (!id) return apiError(400, "BAD_REQUEST", "Session id required");

    const session = await auth().api.getSession({ headers: request.headers });
    if (session?.session?.id === id) {
      return apiError(400, "BAD_REQUEST", "You can't log out this device");
    }

    const deleted = await deleteAccountSession(db(), user.id, id);
    if (!deleted) return apiError(404, "NOT_FOUND", "Session not found");

    return Response.json({ revoked: true });
  });
}
