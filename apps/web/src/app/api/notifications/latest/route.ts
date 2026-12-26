import { connection } from "next/server";
import { db } from "@/db/client";
import { declineCall } from "@/lib/chat-calls";
import { etagMatches } from "@/lib/etag";
import { apiError, guarded } from "@/lib/http";
import {
  decodeNotificationCursor,
  listLatestNotifications,
  MAX_NOTIFICATIONS_PER_PAGE,
} from "@/lib/notifications";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { mockMode } from "@/lib/mock-mode";
import { limitRequest } from "@/lib/rate-limit";
import { networkModeFromRequest } from "@/lib/network-mode";
import { requireUser } from "@/lib/session";
import { isUuid } from "@/lib/uuid";

export const maxDuration = 10;

const PRIVATE_NO_STORE = { "Cache-Control": "private, no-store" };

/**
 * GET /api/notifications/latest?since=<cursor>&limit=<n>
 * Lightweight delta endpoint for the extension background watcher. Returns only unseen notification
 * summaries after `since` (or seeds the initial cursor when omitted) and supports `If-None-Match` / `304`.
 */
export async function GET(request: Request) {
  return guarded("notifications-latest:get", async () => {
    await connection();

    const { searchParams } = new URL(request.url);
    const rawSince = searchParams.get("since");
    if (rawSince !== null && rawSince !== "" && !decodeNotificationCursor(rawSince)) {
      return apiError(400, "BAD_REQUEST", "Invalid notification cursor");
    }

    const rawLimit = searchParams.get("limit");
    let limit = 5;
    if (rawLimit !== null) {
      const n = Number.parseInt(rawLimit, 10);
      if (!Number.isFinite(n) || n < 1) {
        return apiError(400, "BAD_REQUEST", "limit must be an integer >= 1");
      }
      limit = Math.min(MAX_NOTIFICATIONS_PER_PAGE, n);
    }

    if (mockMode()) {
      return Response.json(
        { cursor: null, items: [], unreadCount: 0 },
        { headers: PRIVATE_NO_STORE },
      );
    }

    const user = await requireUser();
    if (user instanceof Response) return user;

    // Rate limit and the lock gate run in parallel: neither depends on the other and this
    // endpoint is polled by the extension watcher, so the saved round-trip is the win.
    const [limited, lockBlock] = await Promise.all([
      limitRequest(`notifications-latest:${user.id}`, 120),
      // Locked sessions never stream or read private data: the server re-verifies the unlock
      // cookie and force-lock state on every connect, so a locked tab cannot keep leeching balances.
      requireAppLockReadAccess(db(), request, user.id),
    ]);
    if (limited) return limited;
    if (lockBlock) return lockBlock;

    const rawDeclineCall = searchParams.get("declineCall");
    if (
      rawDeclineCall &&
      isUuid(rawDeclineCall) &&
      request.headers.get("x-fazer-orb-action") === "decline"
    ) {
      await declineCall(db(), { userId: user.id, callId: rawDeclineCall }).catch(() => {});
    }

    const result = await listLatestNotifications(db(), {
      userId: user.id,
      since: rawSince && rawSince.length > 0 ? rawSince : null,
      limit,
      networkMode: networkModeFromRequest(request),
    });

    const clientEtag = request.headers.get("if-none-match") ?? searchParams.get("etag");
    if (etagMatches(clientEtag, result.etag)) {
      return new Response(null, {
        status: 304,
        headers: {
          ETag: result.etag,
          ...PRIVATE_NO_STORE,
        },
      });
    }

    return Response.json(
      {
        items: result.items,
        cursor: result.cursor,
        unreadCount: result.unreadCount,
        ...(result.activeCallId ? { activeCallId: result.activeCallId } : {}),
        ...(result.liveCallId ? { liveCallId: result.liveCallId } : {}),
      },
      {
        headers: {
          ETag: result.etag,
          ...PRIVATE_NO_STORE,
        },
      },
    );
  });
}
