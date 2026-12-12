import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  notificationsDeleteResponse,
  notificationsReadRequest,
  notificationsResponse,
} from "./api/contract";
import {
  decodeNotificationCursor,
  encodeNotificationCursor,
  MAX_NOTIFICATIONS_PER_PAGE,
  MAX_NOTIFICATIONS_PER_USER,
  notificationFilterToType,
  formatNotificationSummary,
} from "./notifications";
import { formatNotificationTime } from "./use-notifications";
import {
  emitWalletNotificationEvent,
  subscribeWalletNotificationEvents,
  type WalletNotificationEvent,
} from "./wallet-events";

describe("notifications", () => {
  it("maps filter tabs to database notification types and enforces constants", () => {
    expect(MAX_NOTIFICATIONS_PER_PAGE).toBe(10);
    expect(MAX_NOTIFICATIONS_PER_USER).toBe(100);
    expect(notificationFilterToType("all")).toBeUndefined();
    expect(notificationFilterToType("payments")).toBe("payment");
    expect(notificationFilterToType("security")).toBe("security");
    expect(notificationFilterToType("people")).toBe("system");
  });

  it("round-trips valid cursors and rejects malformed cursors", () => {
    const id = randomUUID();
    const createdAt = new Date("2026-11-20T08:30:15.123Z");
    const encoded = encodeNotificationCursor(createdAt, id);
    const decoded = decodeNotificationCursor(encoded);

    expect(decoded).not.toBeNull();
    expect(decoded?.id).toBe(id);
    expect(decoded?.createdAt.toISOString()).toBe(createdAt.toISOString());

    expect(decodeNotificationCursor("")).toBeNull();
    expect(decodeNotificationCursor("not-a-valid-cursor")).toBeNull();
    expect(
      decodeNotificationCursor(
        Buffer.from("2026-11-20T08:30:15.123Z|not-a-uuid", "utf8").toString("base64url"),
      ),
    ).toBeNull();
    expect(
      decodeNotificationCursor(
        Buffer.from(`not-a-date|${id}`, "utf8").toString("base64url"),
      ),
    ).toBeNull();
  });

  it("validates API contract schemas for paginated listing, deletion, and marking read", () => {
    const id = randomUUID();
    const item = {
      id,
      type: "payment" as const,
      title: "USDC Received",
      body: "Received 25.00 USDC on Arc Testnet.",
      metadata: {
        category: "payment" as const,
        actionUrl: "/activity",
        actionLabel: "View Activity",
        chain: "arc",
        amountUsdc: "25.00",
        status: "Completed",
      },
      readAt: null,
      createdAt: "2026-11-20T08:00:00.000Z",
    };
    const validList = notificationsResponse.safeParse({
      items: [item],
      notifications: [item],
      unreadCount: 1,
      page: 1,
      pageSize: 10,
      totalCount: 25,
      totalPages: 3,
      hasPrevious: false,
      hasNext: true,
    });
    expect(validList.success).toBe(true);

    expect(notificationsDeleteResponse.safeParse({ deletedCount: 12, unreadCount: 0 }).success).toBe(true);
    expect(notificationsDeleteResponse.safeParse({ deletedCount: -1, unreadCount: 0 }).success).toBe(false);

    expect(notificationsReadRequest.safeParse({ id }).success).toBe(true);
    expect(notificationsReadRequest.safeParse({ all: true }).success).toBe(true);
    expect(notificationsReadRequest.safeParse({ all: false }).success).toBe(false);
    expect(notificationsReadRequest.safeParse({ id: "bad-id" }).success).toBe(false);
  });

  it("delivers real-time notification events scoped per user", () => {
    const receivedA: WalletNotificationEvent[] = [];
    const receivedB: WalletNotificationEvent[] = [];

    const unsubA = subscribeWalletNotificationEvents("user-a", (p) => receivedA.push(p));
    const unsubB = subscribeWalletNotificationEvents("user-b", (p) => receivedB.push(p));

    emitWalletNotificationEvent("user-a", { unreadCount: 3, notificationId: "n-1" });
    emitWalletNotificationEvent("user-b", { unreadCount: 0 });

    unsubA();
    unsubB();

    emitWalletNotificationEvent("user-a", { unreadCount: 4 });

    expect(receivedA).toEqual([{ unreadCount: 3, notificationId: "n-1" }]);
    expect(receivedB).toEqual([{ unreadCount: 0 }]);
  });

  it("formats relative notification timestamps cleanly", () => {
    const now = Date.parse("2026-11-20T12:00:00.000Z");
    expect(formatNotificationTime("2026-11-20T11:59:40.000Z", now)).toBe("Just now");
    expect(formatNotificationTime("2026-11-20T11:50:00.000Z", now)).toBe("10m ago");
    expect(formatNotificationTime("2026-11-20T10:00:00.000Z", now)).toBe("2h ago");
    expect(formatNotificationTime("2026-11-19T11:00:00.000Z", now)).toBe("Yesterday");
    expect(formatNotificationTime("2026-11-17T11:00:00.000Z", now)).toBe("3d ago");
  });
  it("keeps stock and non-USDC symbols in compact payment summaries", () => {
    expect(formatNotificationSummary({
      type: "payment",
      title: "MCD Received",
      body: "Received 2.5 MCD on Base.",
    })).toBe("2.5 MCD received on Base");

    expect(formatNotificationSummary({
      type: "payment",
      title: "Payment Claimed",
      body: "@recipient claimed 1.25 NFLX on X.",
    })).toBe("@recipient claimed your 1.25 NFLX");

    expect(formatNotificationSummary({
      type: "payment",
      title: "Payment Refunded",
      body: "Refunded 0.75 ETH to your wallet.",
    })).toBe("Refunded 0.75 ETH");
  });

});
