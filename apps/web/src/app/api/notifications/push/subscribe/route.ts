import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { apiError, badRequest, guarded } from "@/lib/http";
import { savePushSubscription } from "@/lib/push-notifications";
import { isAllowedPushEndpoint } from "@/lib/ssrf-guard";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";

const subscribeSchema = z.object({
  endpoint: z.url().max(2048),
  keys: z.object({
    p256dh: z.string().min(20).max(256),
    auth: z.string().min(8).max(256),
  }),
});

/** POST /api/notifications/push/subscribe, registers the current browser/device for Web Push. */
export async function POST(request: Request) {
  return guarded("notifications/push:subscribe", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;
    const limited = await limitRequest(`push-subscribe:${user.id}`, 30);
    if (limited) return limited;

    const parsed = subscribeSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequest(parsed.error);

    // The endpoint is POSTed to server-side with every push, so it must be a real browser-vendor
    // push service - anything else is a blind SSRF into whatever URL the caller supplies.
    if (!isAllowedPushEndpoint(parsed.data.endpoint)) {
      return apiError(400, "BAD_REQUEST", "Endpoint is not a recognized browser push service");
    }

    const subscription = await savePushSubscription(db(), {
      userId: user.id,
      endpoint: parsed.data.endpoint,
      p256dh: parsed.data.keys.p256dh,
      auth: parsed.data.keys.auth,
      userAgent: request.headers.get("user-agent"),
    });
    return Response.json({ ok: true, subscriptionId: subscription?.id ?? null });
  });
}
