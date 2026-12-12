import { beforeEach, describe, expect, it, vi } from "vitest";

const publishChatEventMock = vi.fn(async (..._args: unknown[]) => {});
const emitWalletNotificationEventMock = vi.fn((..._args: unknown[]) => {});

vi.mock("@/lib/chat-events", () => ({
  publishChatEvent: (...args: unknown[]) => publishChatEventMock(...args),
}));

vi.mock("@/lib/wallet-events", () => ({
  emitWalletNotificationEvent: (...args: unknown[]) => emitWalletNotificationEventMock(...args),
}));

import { acceptCall } from "@/lib/chat-calls";

describe("acceptCall idempotency", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 200 ok and republishes call:accepted with renegotiate flag on repeated accept", async () => {
    const existingRow = {
      id: "call-1",
      conversationId: "conv-1",
      callerId: "caller-1",
      calleeId: "callee-1",
      status: "accepted" as const,
      callerKeyVersion: 1,
      calleeKeyVersion: 1,
      createdAt: new Date("2026-11-29T06:00:00.000Z"),
      answeredAt: new Date("2026-11-29T06:00:02.000Z"),
      connectedAt: null,
      endedAt: null,
      endedBy: null,
      endReason: null,
    };

    const fakeDb = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [existingRow],
          }),
        }),
      }),
    };

    const res = await acceptCall(fakeDb as never, {
      userId: "callee-1",
      callId: "call-1",
      now: new Date("2026-11-29T06:00:10.000Z"),
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.id).toBe("call-1");
      expect(res.value.status).toBe("accepted");
    }
    expect(publishChatEventMock).toHaveBeenCalledTimes(1);
    expect(publishChatEventMock).toHaveBeenCalledWith(
      fakeDb,
      ["caller-1", "callee-1"],
      expect.objectContaining({
        type: "call:accepted",
        conversationId: "conv-1",
        data: expect.objectContaining({ renegotiate: true }),
      }),
    );
    expect(emitWalletNotificationEventMock).toHaveBeenCalledWith("callee-1", {
      unreadCount: 0,
      notificationId: "call-1",
    });
  });
});
