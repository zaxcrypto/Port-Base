import { connection } from "next/server";
import { db } from "@/db/client";
import { notificationsReadRequest } from "@/lib/api/contract";
import { mockMarkNotificationsRead, mockMode } from "@/lib/api/mocks";
import { badRequest, guarded, mockResponse } from "@/lib/http";
import { markNotificationsRead } from "@/lib/notifications";
import { limitRequest } from "@/lib/rate-limit";
import { networkModeFromRequest } from "@/lib/network-mode";
import { requireUser } from "@/lib/session";

/**
 * POST /api/notifications/read
 * Marks a single notification (`{ id }`) or all unread notifications (`{ all: true }`) read.
 */
export async function POST(request: Request) {
  return guarded("notifications:read", async () => {
    await connection();

    const mocked = mockMode();
    const user = mocked ? null : await requireUser();
    if (user instanceof Response) return user;

    if (user) {
      const limited = await limitRequest(`notifications-read:${user.id}`, 60);
      if (limited) return limited;
    }

    const parsed = notificationsReadRequest.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequest(parsed.error);

    if (mocked || !user) return mockResponse(mockMarkNotificationsRead(parsed.data));

    const res = await markNotificationsRead(db(), {
      userId: user.id,
      target: parsed.data,
      networkMode: networkModeFromRequest(request),
    });

    return Response.json(res);
  });
}
