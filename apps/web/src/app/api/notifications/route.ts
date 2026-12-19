export const maxDuration = 10;

import { connection } from "next/server";
import { db } from "@/db/client";
import { notificationFilterSchema, notificationTypeSchema, type NotificationFilter } from "@/lib/api/contract";
import { mockDeleteAllNotifications, mockListNotifications, mockMode } from "@/lib/api/mocks";
import { apiError, guarded, mockResponse } from "@/lib/http";
import {
  deleteAllNotifications,
  listNotifications,
  MAX_NOTIFICATIONS_PER_PAGE,
} from "@/lib/notifications";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { limitRequest } from "@/lib/rate-limit";
import { networkModeFromRequest } from "@/lib/network-mode";
import { coalesceInFlight } from "@/lib/server-coalesce";
import { requireUser } from "@/lib/session";

/**
 * GET /api/notifications?page=<n>&limit=<n>&filter=<all|payments|security|people>
 * Returns newest-first user notifications with strict 10-per-page server-side pagination,
 * server-side category filtering, and total unread count.
 */
export async function GET(request: Request) {
  return guarded("notifications:get", async () => {
    await connection();

    const { searchParams } = new URL(request.url);

    const rawPage = searchParams.get("page");
    let page = 1;
    if (rawPage !== null) {
      const n = Number.parseInt(rawPage, 10);
      if (!Number.isFinite(n) || n < 1) {
        return apiError(400, "BAD_REQUEST", "page must be an integer >= 1");
      }
      page = n;
    }

    const rawLimit = searchParams.get("limit");
    let limit = MAX_NOTIFICATIONS_PER_PAGE;
    if (rawLimit !== null) {
      const n = Number.parseInt(rawLimit, 10);
      if (!Number.isFinite(n) || n < 1) {
        return apiError(400, "BAD_REQUEST", "limit must be an integer >= 1");
      }
      limit = Math.min(MAX_NOTIFICATIONS_PER_PAGE, n);
    }

    const rawFilter = searchParams.get("filter");
    let filter: NotificationFilter = "all";
    if (rawFilter !== null) {
      const parsedFilter = notificationFilterSchema.safeParse(rawFilter);
      if (!parsedFilter.success) {
        return apiError(400, "BAD_REQUEST", "Invalid notification filter");
      }
      filter = parsedFilter.data;
    }

    const rawType = searchParams.get("type");
    let type: "payment" | "security" | "system" | undefined;
    if (rawType !== null) {
      const parsedType = notificationTypeSchema.safeParse(rawType);
      if (!parsedType.success) {
        return apiError(400, "BAD_REQUEST", "Invalid notification type");
      }
      type = parsedType.data;
    }

    if (mockMode()) return mockResponse(mockListNotifications({ page, limit, filter }));

    const user = await requireUser();
    if (user instanceof Response) return user;

    const limited = await limitRequest(`notifications-get:${user.id}`, 120);
    if (limited) return limited;

    // Locked sessions never stream or read private data: the server re-verifies the unlock
    // cookie and force-lock state on every connect, so a locked tab cannot keep leeching balances.
    const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
    if (lockBlock) return lockBlock;

    const networkMode = networkModeFromRequest(request);
    const result = await coalesceInFlight(
      `notifications:${user.id}:${page}:${limit}:${filter}:${type ?? ""}:${networkMode}`,
      () =>
        listNotifications(db(), {
          userId: user.id,
          page,
          limit,
          filter,
          type,
          networkMode,
        }),
    );

    return Response.json(result);
  });
}

/**
 * DELETE /api/notifications
 * Permanently deletes all notifications belonging to the authenticated session user.
 */
export async function DELETE(request: Request) {
  return guarded("notifications:delete", async () => {
    await connection();

    if (mockMode()) return mockResponse(mockDeleteAllNotifications());

    const user = await requireUser();
    if (user instanceof Response) return user;

    const limited = await limitRequest(`notifications-delete:${user.id}`, 30);
    if (limited) return limited;

    const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
    if (lockBlock) return lockBlock;

    const result = await deleteAllNotifications(db(), user.id, networkModeFromRequest(request));
    return Response.json(result);
  });
}
