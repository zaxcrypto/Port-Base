import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { badRequest, guarded } from "@/lib/http";
import { disablePushSubscription } from "@/lib/push-notifications";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";

const unsubscribeSchema = z.object({ endpoint: z.url().max(2048) });

/** DELETE /api/notifications/push/unsubscribe, disables push for this browser endpoint only. */
export async function DELETE(request: Request) {
  return guarded("notifications/push:unsubscribe", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;
    const limited = await limitRequest(`push-unsubscribe:${user.id}`, 30);
    if (limited) return limited;

    const parsed = unsubscribeSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequest(parsed.error);

    await disablePushSubscription(db(), { userId: user.id, endpoint: parsed.data.endpoint });
    return Response.json({ ok: true });
  });
}
