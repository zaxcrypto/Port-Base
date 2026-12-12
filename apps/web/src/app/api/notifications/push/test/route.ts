import { connection } from "next/server";
import { db } from "@/db/client";
import { apiError, guarded } from "@/lib/http";
import { sendPushToUser } from "@/lib/push-notifications";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";

/** POST /api/notifications/push/test, sends a visible test push to the user's enabled devices. */
export async function POST() {
  return guarded("notifications/push:test", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;
    const limited = await limitRequest(`push-test:${user.id}`, 10);
    if (limited) return limited;

    const result = await sendPushToUser(db(), user.id, {
      kind: "notification",
      title: "Fazer notifications are on",
      body: "Calls, payments and updates can now reach this device.",
      url: "/chat",
      tag: "fazer-push-test",
      icon: "/apple-icon.png",
      badge: "/icon.svg",
    });
    if (result.sent === 0) return apiError(404, "NOT_FOUND", "No enabled push subscriptions");
    return Response.json({ ok: true, ...result });
  });
}
