import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const sendNotificationMock = vi.fn();
const setVapidDetailsMock = vi.fn();

vi.mock("web-push", () => ({
  sendNotification: (...args: unknown[]) => sendNotificationMock(...args),
  setVapidDetails: (...args: unknown[]) => setVapidDetailsMock(...args),
}));

vi.mock("./env", () => ({
  pushEnv: () => ({
    VAPID_SUBJECT: "mailto:alerts@fazer.pro",
    NEXT_PUBLIC_VAPID_PUBLIC_KEY: "public-vapid-key",
    VAPID_PRIVATE_KEY: "private-vapid-key",
  }),
}));

vi.mock("./log", () => ({ log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

vi.mock("./wallet-events", () => ({
  emitWalletNotificationEvent: vi.fn(),
}));

import { formatNotificationSummary, notify } from "./notifications";
import { normalizePushTopic, sendPushToUser } from "./push-notifications";

function fakePushDb(subscriptions = [
  { endpoint: "https://fcm.googleapis.com/fcm/send/sub-1", p256dh: "p256dh-1", auth: "auth-1" },
]) {
  const select = vi.fn(() => ({
    from: () => ({
      where: async () => subscriptions,
    }),
  }));
  const delWhere = vi.fn(async () => { });
  const del = vi.fn(() => ({ where: delWhere }));
  return { select, delete: del, delWhere };
}

function fakeNotifyDb(insertedRow = { id: "11111111-1111-4111-8111-111111111111", userId: "user-1" }) {
  const selectCalls: string[] = [];
  const select = vi.fn((shape: Record<string, unknown>) => {
    const keys = Object.keys(shape).join(",");
    selectCalls.push(keys);
    if (keys.includes("unread")) {
      return { from: () => ({ where: async () => [{ unread: 1 }] }) };
    }
    if (keys.includes("endpoint")) {
      return {
        from: () => ({
          where: async () => [{ endpoint: "https://fcm.googleapis.com/fcm/send/sub-1", p256dh: "p256dh-1", auth: "auth-1" }],
        }),
      };
    }
    return { from: () => ({ where: async () => [] }) };
  });

  const insert = vi.fn(() => ({
    values: () => ({
      onConflictDoNothing: () => ({ returning: async () => [insertedRow] }),
      onConflictDoUpdate: () => ({ returning: async () => [insertedRow] }),
    }),
  }));
  const execute = vi.fn(async () => { });

  return { select, insert, execute, selectCalls };
}

describe("Web Push topic normalization and multi-type dispatch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sendNotificationMock.mockResolvedValue({ statusCode: 201 });
  });

  it("normalizes long chat-<uuid> and call-<uuid> topics to <= 32 URL-safe base64 chars", () => {
    const shortTopic = "fazer-push-test";
    expect(normalizePushTopic(shortTopic)).toBe(shortTopic);
    expect(normalizePushTopic("   ")).toBeUndefined();

    const longChatTopic = "chat-550e8400-e29b-41d4-a716-446655440000";
    expect(longChatTopic.length).toBe(41);
    const normalizedA = normalizePushTopic(longChatTopic);
    const normalizedB = normalizePushTopic(longChatTopic);
    expect(normalizedA).toBe(normalizedB);
    expect(normalizedA).toBeDefined();
    expect(normalizedA!.length).toBeLessThanOrEqual(32);
    expect(normalizedA).toMatch(/^[A-Za-z0-9_-]{1,32}$/);
  });

  it("sendPushToUser normalizes topics and prunes 410 subscriptions without throwing", async () => {
    const db = fakePushDb([
      { endpoint: "https://fcm.googleapis.com/fcm/send/alive", p256dh: "k1", auth: "a1" },
      { endpoint: "https://fcm.googleapis.com/fcm/send/dead", p256dh: "k2", auth: "a2" },
    ]);
    sendNotificationMock
      .mockResolvedValueOnce({ statusCode: 201 })
      .mockRejectedValueOnce({ statusCode: 410, message: "Gone" });

    const res = await sendPushToUser(
      db as never,
      "user-1",
      { kind: "notification", title: "New message", body: "sent you a message" },
      { urgency: "high", ttlSeconds: 300, topic: "chat-550e8400-e29b-41d4-a716-446655440000" },
    );

    expect(res).toEqual({ sent: 1, pruned: 1 });
    expect(db.delete).toHaveBeenCalledTimes(1);
    const sentOptions = sendNotificationMock.mock.calls[0]?.[2] as {
      topic?: string;
      urgency?: string;
      timeout?: number;
    };
    expect(sentOptions.urgency).toBe("high");
    expect(sentOptions.timeout).toBe(3000);
    expect(sentOptions.topic).toMatch(/^[A-Za-z0-9_-]{1,32}$/);
  });

  it("prunes 403 subscriptions whose VAPID sender identity can never succeed again", async () => {
    const db = fakePushDb([
      { endpoint: "https://fcm.googleapis.com/fcm/send/stale-vapid", p256dh: "k1", auth: "a1" },
      { endpoint: "https://fcm.googleapis.com/fcm/send/alive", p256dh: "k2", auth: "a2" },
    ]);
    sendNotificationMock
      .mockRejectedValueOnce({ statusCode: 403, message: "Forbidden" })
      .mockResolvedValueOnce({ statusCode: 201 });

    const res = await sendPushToUser(
      db as never,
      "user-1",
      { kind: "notification", title: "USDC Received", body: "Received 1.00 USDC" },
      {},
    );

    expect(res).toEqual({ sent: 1, pruned: 1 });
    expect(db.delete).toHaveBeenCalledTimes(1);
  });

  it("prunes non-vendor endpoints instead of POSTing to them (SSRF defense in depth)", async () => {
    const db = fakePushDb([
      { endpoint: "https://evil.example.com/ssrf", p256dh: "k1", auth: "a1" },
      { endpoint: "https://169.254.169.254/latest/meta-data", p256dh: "k2", auth: "a2" },
      { endpoint: "https://fcm.googleapis.com/fcm/send/legit", p256dh: "k3", auth: "a3" },
    ]);
    sendNotificationMock.mockResolvedValueOnce({ statusCode: 201 });

    const res = await sendPushToUser(
      db as never,
      "user-1",
      { kind: "notification", title: "USDC Received", body: "Received 1.00 USDC" },
      {},
    );

    expect(res).toEqual({ sent: 1, pruned: 2 });
    expect(sendNotificationMock).toHaveBeenCalledTimes(1);
    expect((sendNotificationMock.mock.calls[0]?.[0] as { endpoint: string }).endpoint).toBe(
      "https://fcm.googleapis.com/fcm/send/legit",
    );
    expect(db.delete).toHaveBeenCalledTimes(2);
  });

  it("notify dispatches high-urgency push for USDC received, chat messages, refunds, and calls without blocking on push failure", async () => {
    const events = [
      {
        label: "usdc-received",
        input: {
          userId: "user-1",
          type: "payment" as const,
          title: "USDC Received",
          body: "Received 10.00 USDC from @alice on Arc Testnet.",
          dedupeKey: "fazer-transfer:received:tx1",
          metadata: { category: "payment" as const, sender: { username: "alice" } },
        },
        expectUrgency: "high",
        expectRenotify: false,
      },
      {
        label: "chat-message",
        input: {
          userId: "user-1",
          type: "system" as const,
          title: "Alice",
          body: "sent you a message",
          dedupeKey: "chat-message:conv-1:user-1",
          replaceOnConflict: true,
          metadata: { category: "chat" as const, conversationId: "550e8400-e29b-41d4-a716-446655440000" },
          pushTag: "chat-550e8400-e29b-41d4-a716-446655440000",
          pushTopic: "chat-550e8400-e29b-41d4-a716-446655440000",
          pushSuppressWhenVisible: true,
        },
        expectUrgency: "high",
        expectRenotify: true,
      },
      {
        label: "refund",
        input: {
          userId: "user-1",
          type: "payment" as const,
          title: "Payment Refunded",
          body: "Your 25.00 USDC transfer to @bob on X expired unclaimed and has been refunded to your wallet.",
          dedupeKey: "payment:refunded:pay-1",
        },
        expectUrgency: "high",
        expectRenotify: false,
      },
      {
        label: "missed-call",
        input: {
          userId: "user-1",
          type: "system" as const,
          title: "Missed voice call",
          body: "Missed voice call from Alice",
          dedupeKey: "call:missed:call-1",
          metadata: { category: "call" as const, sender: { username: "alice" } },
          pushTag: "call-550e8400-e29b-41d4-a716-446655440000",
        },
        expectUrgency: "high",
        expectRenotify: true,
      },
    ];

    for (const evt of events) {
      sendNotificationMock.mockClear();
      const db = fakeNotifyDb();
      const result = await notify(db as never, evt.input);
      expect(result.created).toBe(true);
      expect(sendNotificationMock, evt.label).toHaveBeenCalledTimes(1);
      const rawPayload = JSON.parse(sendNotificationMock.mock.calls[0][1] as string) as {
        renotify?: boolean;
        kind?: string;
        title?: string;
      };
      const pushOpts = sendNotificationMock.mock.calls[0][2] as { urgency?: string; topic?: string };
      expect(rawPayload.kind).toBe("notification");
      expect(rawPayload.renotify).toBe(evt.expectRenotify);
      expect(pushOpts.urgency).toBe(evt.expectUrgency);
      if (pushOpts.topic) {
        expect(pushOpts.topic.length).toBeLessThanOrEqual(32);
      }
    }

    // Never throws into caller when web push rejects unexpectedly.
    sendNotificationMock.mockRejectedValueOnce(new Error("Push gateway timeout"));
    const db = fakeNotifyDb();
    await expect(notify(db as never, events[0].input)).resolves.toMatchObject({ created: true });
  });

  it("formats concise ASCII-only single-line summaries for orb pills", () => {
    expect(
      formatNotificationSummary({
        type: "payment",
        title: "USDC Received",
        body: "Received 10.00 USDC from @jerallaire on Arc Testnet.",
        metadata: { category: "payment", sender: { username: "jerallaire" } },
      }),
    ).toBe("10 USDC received from @jerallaire");

    expect(
      formatNotificationSummary({
        type: "payment",
        title: "USDC Received",
        body: "Received 10.50 USDC on Base Sepolia.",
        metadata: { category: "payment", amountUsdc: "10.50", chain: "base" },
      }),
    ).toBe("10.50 USDC received on Base");

    expect(
      formatNotificationSummary({
        type: "system",
        title: "Alice",
        body: "sent you a message",
        metadata: { category: "chat", sender: { username: "alice" } },
      }),
    ).toBe("Message from @alice");

    expect(
      formatNotificationSummary({
        type: "payment",
        title: "Payment Refunded",
        body: "Your 15.00 USDC transfer to @bob on X expired unclaimed and has been refunded to your wallet.",
      }),
    ).toBe("Refunded 15 USDC");

    expect(
      formatNotificationSummary({
        type: "system",
        title: "Incoming call",
        body: "Voice call",
        metadata: { category: "call", sender: { username: "dev" } },
      }),
    ).toBe("Incoming call from @dev");
  });

  it("sw.js shows USDC Received push payloads cleanly without suppressing non-call types", async () => {
    const swSource = readFileSync(join(process.cwd(), "public/sw.js"), "utf8");
    const listeners: Record<string, (event: unknown) => void> = {};
    const showNotification = vi.fn<(_title: string, _options?: Record<string, unknown>) => Promise<void>>(
      async () => { },
    );
    const fakeSelf = {
      location: { origin: "https://fazer.pro" },
      addEventListener: (event: string, fn: (e: unknown) => void) => {
        listeners[event] = fn;
      },
      skipWaiting: vi.fn(),
      clients: { claim: vi.fn(), matchAll: vi.fn(async () => []) },
      registration: { showNotification, getNotifications: vi.fn(async () => []) },
    };

    new Function("self", swSource)(fakeSelf);

    let pending: Promise<unknown> | undefined;
    listeners.push({
      data: {
        json: () => ({
          kind: "notification",
          title: "USDC Received",
          body: "Received 10.00 USDC on Arc Testnet.",
          url: "/activity",
          tag: "notification-1",
          renotify: true,
        }),
      },
      waitUntil: (promise: Promise<unknown>) => {
        pending = promise;
      },
    });
    await pending;

    expect(showNotification).toHaveBeenCalledTimes(1);
    expect(showNotification).toHaveBeenCalledWith(
      "USDC Received",
      expect.objectContaining({
        body: "Received 10.00 USDC on Arc Testnet.",
        tag: "notification-1",
        renotify: true,
      }),
    );
    const showOpts = showNotification.mock.calls[0]?.[1] as Record<string, unknown>;
    expect("actions" in showOpts).toBe(false);
    expect("silent" in showOpts).toBe(false);
  });

  it("sw.js acknowledges ringing on incoming call push and routes Accept/Decline reliably", async () => {
    const swSource = readFileSync(join(process.cwd(), "public/sw.js"), "utf8");
    const listeners: Record<string, (event: unknown) => void> = {};
    const fetchCalls: Array<{ url: string; method: string }> = [];
    const postedMessages: unknown[] = [];
    const openedUrls: string[] = [];
    let mockClients: Array<{ url: string; visibilityState: string; focus: () => Promise<void>; postMessage: (m: unknown) => void; navigate: (u: string) => Promise<void> }> = [];
    const showNotification = vi.fn<(_title: string, _options?: Record<string, unknown>) => Promise<void>>(
      async () => {},
    );
    const fakeFetch = vi.fn(async (input: string, init?: RequestInit) => {
      fetchCalls.push({ url: String(input), method: init?.method ?? "GET" });
      return new Response(null, { status: 200 });
    });
    vi.stubGlobal("fetch", fakeFetch);

    try {
      const fakeSelf = {
        location: { origin: "https://fazer.pro" },
        addEventListener: (event: string, fn: (e: unknown) => void) => {
          listeners[event] = fn;
        },
        skipWaiting: vi.fn(),
        clients: {
          claim: vi.fn(),
          matchAll: vi.fn(async () => mockClients),
          openWindow: vi.fn(async (url: string) => {
            openedUrls.push(url);
          }),
        },
        registration: { showNotification, getNotifications: vi.fn(async () => []) },
      };

      new Function("self", swSource)(fakeSelf);

      // 1. Push arrives -> shows call notification AND sends /ringing ack immediately.
      let pushPending: Promise<unknown> | undefined;
      listeners.push({
        data: {
          json: () => ({
            kind: "call",
            callId: "call-123",
            conversationId: "conv-1",
            title: "Dev",
            body: "Incoming encrypted voice call...",
            url: "/chat?conversation=conv-1",
            tag: "call-call-123",
          }),
        },
        waitUntil: (p: Promise<unknown>) => {
          pushPending = p;
        },
      });
      await pushPending;
      expect(fetchCalls).toContainEqual({ url: "/api/chat/calls/call-123/ringing", method: "POST" });

      // 2. Notification click Accept with an open client posts CALL_ACTION: ACCEPT to it.
      mockClients = [
        {
          url: "https://fazer.pro/wallet",
          visibilityState: "visible",
          focus: async () => {},
          postMessage: (m) => postedMessages.push(m),
          navigate: async () => {},
        },
      ];
      let acceptPending: Promise<unknown> | undefined;
      listeners.notificationclick({
        action: "accept",
        notification: {
          close: vi.fn(),
          data: { kind: "call", callId: "call-123", conversationId: "conv-1", url: "/chat?conversation=conv-1" },
        },
        waitUntil: (p: Promise<unknown>) => {
          acceptPending = p;
        },
      });
      await acceptPending;
      expect(postedMessages).toContainEqual({ type: "CALL_ACTION", action: "ACCEPT", callId: "call-123" });

      // 3. Notification click Accept with NO open client opens /chat with callId + callAction=accept + answerCall.
      mockClients = [];
      let openPending: Promise<unknown> | undefined;
      listeners.notificationclick({
        action: "accept",
        notification: {
          close: vi.fn(),
          data: { kind: "call", callId: "call-123", conversationId: "conv-1", url: "/chat?conversation=conv-1" },
        },
        waitUntil: (p: Promise<unknown>) => {
          openPending = p;
        },
      });
      await openPending;
      expect(openedUrls[0]).toContain("callId=call-123");
      expect(openedUrls[0]).toContain("callAction=accept");
      expect(openedUrls[0]).toContain("answerCall=call-123");

      // 4. Notification click Decline POSTs /decline and notifies clients.
      let declinePending: Promise<unknown> | undefined;
      listeners.notificationclick({
        action: "decline",
        notification: {
          close: vi.fn(),
          data: { kind: "call", callId: "call-123" },
        },
        waitUntil: (p: Promise<unknown>) => {
          declinePending = p;
        },
      });
      await declinePending;
      expect(fetchCalls).toContainEqual({ url: "/api/chat/calls/call-123/decline", method: "POST" });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("sw.js wakes open Fazer windows with CALL_ACTION SYNC the moment a call push lands", async () => {
    const swSource = readFileSync(join(process.cwd(), "public/sw.js"), "utf8");
    const listeners: Record<string, (event: unknown) => void> = {};
    const postedMessages: unknown[] = [];
    const foreignMessages: unknown[] = [];
    const showNotification = vi.fn<(_title: string, _options?: Record<string, unknown>) => Promise<void>>(
      async () => {},
    );
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 200 })));
    try {
      const fakeSelf = {
        location: { origin: "https://fazer.pro" },
        addEventListener: (event: string, fn: (e: unknown) => void) => {
          listeners[event] = fn;
        },
        skipWaiting: vi.fn(),
        clients: {
          claim: vi.fn(),
          matchAll: vi.fn(async () => [
            {
              url: "https://fazer.pro/wallet",
              visibilityState: "hidden",
              postMessage: (m: unknown) => postedMessages.push(m),
            },
            {
              url: "https://evil.example.com/phish",
              visibilityState: "hidden",
              postMessage: (m: unknown) => foreignMessages.push(m),
            },
          ]),
          openWindow: vi.fn(),
        },
        registration: { showNotification, getNotifications: vi.fn(async () => []) },
      };

      new Function("self", swSource)(fakeSelf);

      let pending: Promise<unknown> | undefined;
      listeners.push({
        data: {
          json: () => ({
            kind: "call",
            callId: "call-wake",
            conversationId: "conv-1",
            title: "Dev",
            body: "Incoming encrypted voice call...",
            url: "/chat?conversation=conv-1",
          }),
        },
        waitUntil: (p: Promise<unknown>) => {
          pending = p;
        },
      });
      await pending;
      // The backgrounded Fazer tab learns about the ring immediately, never a foreign origin.
      expect(postedMessages).toContainEqual({ type: "CALL_ACTION", action: "SYNC", callId: "call-wake" });
      expect(foreignMessages).toHaveLength(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("sw.js tags incoming calls deterministically as fazer-call-<id> with callId in data", async () => {
    const swSource = readFileSync(join(process.cwd(), "public/sw.js"), "utf8");
    const listeners: Record<string, (event: unknown) => void> = {};
    const showNotification = vi.fn<(_title: string, _options?: Record<string, unknown>) => Promise<void>>(
      async () => {},
    );
    const fakeSelf = {
      location: { origin: "https://fazer.pro" },
      addEventListener: (event: string, fn: (e: unknown) => void) => {
        listeners[event] = fn;
      },
      skipWaiting: vi.fn(),
      clients: { claim: vi.fn(), matchAll: vi.fn(async () => []) },
      registration: { showNotification, getNotifications: vi.fn(async () => []) },
    };

    new Function("self", swSource)(fakeSelf);

    let pending: Promise<unknown> | undefined;
    listeners.push({
      data: {
        json: () => ({
          kind: "call",
          callId: "call-abc",
          conversationId: "conv-1",
          title: "Dev",
          body: "Incoming encrypted voice call...",
          tag: "call-call-abc",
          requireInteraction: true,
        }),
      },
      waitUntil: (p: Promise<unknown>) => {
        pending = p;
      },
    });
    await pending;

    expect(showNotification).toHaveBeenCalledTimes(1);
    const opts = showNotification.mock.calls[0]?.[1] as { tag?: string; data?: { callId?: string } };
    expect(opts.tag).toBe("fazer-call-call-abc");
    expect(opts.data?.callId).toBe("call-abc");
  });

  it("sw.js closes call notifications on CALL_DISMISS_NOTIFICATION by tag and data fallback", async () => {
    const swSource = readFileSync(join(process.cwd(), "public/sw.js"), "utf8");
    const listeners: Record<string, (event: unknown) => void> = {};
    const closed: string[] = [];
    const makeNotification = (label: string) => ({
      label,
      data: { callId: label === "data-match" ? "call-abc" : "other" },
      close: vi.fn(() => {
        closed.push(label);
      }),
    });
    const tagMatch = makeNotification("tag-match");
    const dataMatch = makeNotification("data-match");
    const bystander = makeNotification("bystander");
    const getNotifications = vi.fn(async (filter?: { tag?: string }) => {
      if (filter?.tag === "fazer-call-call-abc") return [tagMatch];
      if (filter?.tag) return [];
      return [tagMatch, dataMatch, bystander];
    });
    const fakeSelf = {
      location: { origin: "https://fazer.pro" },
      addEventListener: (event: string, fn: (e: unknown) => void) => {
        listeners[event] = fn;
      },
      skipWaiting: vi.fn(),
      clients: { claim: vi.fn(), matchAll: vi.fn(async () => []) },
      registration: { showNotification: vi.fn(), getNotifications },
    };

    new Function("self", swSource)(fakeSelf);
    expect(typeof listeners.message).toBe("function");

    let pending: Promise<unknown> | undefined;
    listeners.message({
      data: { type: "CALL_DISMISS_NOTIFICATION", callId: "call-abc" },
      waitUntil: (p: Promise<unknown>) => {
        pending = p;
      },
    });
    await pending;

    expect(getNotifications).toHaveBeenCalledWith({ tag: "fazer-call-call-abc" });
    expect(closed).toContain("tag-match");
    expect(closed).toContain("data-match");
    expect(closed).not.toContain("bystander");

    // Unrelated messages never touch notifications.
    closed.length = 0;
    listeners.message({ data: { type: "SOMETHING_ELSE" }, waitUntil: () => {} });
    expect(closed).toEqual([]);
  });

  it("sw.js replaces the ringing notification with the missed-call card on call-ended missed", async () => {
    const swSource = readFileSync(join(process.cwd(), "public/sw.js"), "utf8");
    const listeners: Record<string, (event: unknown) => void> = {};
    const closed: string[] = [];
    const ringing = { data: { callId: "call-abc" }, close: vi.fn(() => closed.push("ringing")) };
    const getNotifications = vi.fn(async (filter?: { tag?: string }) => {
      if (filter?.tag) return [];
      return [ringing];
    });
    const showNotification = vi.fn<(_title: string, _options?: Record<string, unknown>) => Promise<void>>(
      async () => {},
    );
    const fakeSelf = {
      location: { origin: "https://fazer.pro" },
      addEventListener: (event: string, fn: (e: unknown) => void) => {
        listeners[event] = fn;
      },
      skipWaiting: vi.fn(),
      clients: { claim: vi.fn(), matchAll: vi.fn(async () => []) },
      registration: { showNotification, getNotifications },
    };

    new Function("self", swSource)(fakeSelf);

    // Missed: the stuck ringing notification closes AND the missed-call card shows.
    let missedPending: Promise<unknown> | undefined;
    listeners.push({
      data: {
        json: () => ({
          kind: "call-ended",
          callStatus: "missed",
          callId: "call-abc",
          title: "Missed voice call",
          body: "Missed voice call from Dev",
          tag: "call-call-abc",
        }),
      },
      waitUntil: (p: Promise<unknown>) => {
        missedPending = p;
      },
    });
    await missedPending;
    expect(closed).toContain("ringing");
    expect(showNotification).toHaveBeenCalledTimes(1);
    expect(showNotification).toHaveBeenCalledWith("Missed voice call", expect.objectContaining({ tag: "call-call-abc" }));

    // Normal end: notification closes and no replacement card shows.
    closed.length = 0;
    showNotification.mockClear();
    let endedPending: Promise<unknown> | undefined;
    listeners.push({
      data: {
        json: () => ({
          kind: "call-ended",
          callStatus: "ended",
          callId: "call-abc",
          title: "Call ended",
          tag: "call-call-abc",
        }),
      },
      waitUntil: (p: Promise<unknown>) => {
        endedPending = p;
      },
    });
    await endedPending;
    expect(closed).toContain("ringing");
    expect(showNotification).not.toHaveBeenCalled();
  });

  it("delivers live incoming calls to Dynamic Island even before E2EE PIN unlock and emits wallet events", () => {
    const chatCallsSrc = readFileSync(join(process.cwd(), "src/lib/chat-calls.ts"), "utf8");
    const chatContextSrc = readFileSync(join(process.cwd(), "src/features/chat/chat-context.tsx"), "utf8");
    const callContextSrc = readFileSync(join(process.cwd(), "src/features/chat/calls/call-context.tsx"), "utf8");
    const notificationsSrc = readFileSync(join(process.cwd(), "src/lib/notifications.ts"), "utf8");

    expect(chatCallsSrc).toContain("emitWalletNotificationEvent(row.calleeId");
    expect(chatCallsSrc).toContain("emitWalletNotificationEvent(call.calleeId");
    // The chat stream gate keys on sign-in, app-lock, visibility, and the chat surface - never on
    // E2EE unlock state - so ringing calls still land before the PIN is typed.
    expect(chatContextSrc).toContain("!shouldConnectChatStream({");
    expect(chatContextSrc).toContain("userId: currentUserId");
    expect(chatContextSrc).toContain('new EventSource("/api/chat/stream")');
    expect(callContextSrc).toContain("answerIncomingCallById");
    expect(callContextSrc).toContain('params.get("callAction")');
    expect(notificationsSrc).toContain("findActiveIncomingCallItem");
    expect(notificationsSrc).toContain("activeCallId");
    expect(notificationsSrc).toContain("findLiveCallSignalId");
    expect(notificationsSrc).toContain("liveCallId");
    expect(notificationsSrc).toContain('eq(chatCalls.status, "accepted")');
    expect(notificationsSrc).toContain("LIVE_ACCEPTED_CALL_SIGNAL_WINDOW_MS");
  });

  it("call-context posts CALL_DISMISS_NOTIFICATION to sw.js on every post-ringing transition", () => {
    const callContextSrc = readFileSync(join(process.cwd(), "src/features/chat/calls/call-context.tsx"), "utf8");
    const swSource = readFileSync(join(process.cwd(), "public/sw.js"), "utf8");

    expect(callContextSrc).toContain("CALL_DISMISS_NOTIFICATION");
    expect(callContextSrc).toContain("dismissCallOsNotification");
    expect(callContextSrc).toContain("navigator.serviceWorker.controller");
    expect(callContextSrc).toContain("navigator.serviceWorker.ready");
    // Ringing keeps the push; the effect returns early only for the incoming phase.
    expect(callContextSrc).toContain('if (phase === "incoming") return;');
    // sw.js listens for the dismissal message and closes by deterministic tag + data fallback.
    expect(swSource).toContain('data.type !== "CALL_DISMISS_NOTIFICATION"');
    expect(swSource).toContain("fazer-call-");
    expect(swSource).toContain("notification.data.callId === callId");
  });
});

describe("service worker lifecycle takeover", () => {
  it("dismisses answered rings without ending audio and ignores late pushes and expired clicks", async () => {
    const handlers: Record<string, (event: unknown) => void> = {};
    const close = vi.fn();
    const showNotification = vi.fn();
    const postMessage = vi.fn();
    const worker = {
      location: { origin: "https://fazer.pro" },
      registration: { showNotification, getNotifications: async () => [{ data: { callId: "c1" }, close }] },
      clients: { matchAll: async () => [{ url: "https://fazer.pro/panel", postMessage }] },
      addEventListener: (type: string, fn: (event: unknown) => void) => { handlers[type] = fn; },
    };
    const ack = vi.fn(async () => ({ ok: true, json: async () => ({ call: { status: "ringing" } }) }));
    new Function("self", "fetch", readFileSync(join(process.cwd(), "public/sw.js"), "utf8"))(worker, ack);
    const push = (kind: string) => {
      let pending: Promise<void> | undefined;
      handlers.push({ data: { json: () => ({ kind, callId: "c1" }) }, waitUntil: (p: Promise<void>) => { pending = p; } });
      return pending;
    };
    await push("call");
    expect(showNotification).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith({ type: "CALL_NOTIFICATION_SHOWN", callId: "c1" });
    expect(ack).toHaveBeenCalledTimes(1);
    postMessage.mockClear();
    showNotification.mockClear();
    await push("call-answered");
    expect(close).toHaveBeenCalled();
    expect(postMessage).toHaveBeenCalledWith({ type: "CALL_ACTION", action: "SYNC", callId: "c1" });
    expect(postMessage).toHaveBeenCalledTimes(1);
    await push("call");
    expect(showNotification).not.toHaveBeenCalled();
    const waitUntil = vi.fn();
    handlers.notificationclick({ action: "accept", waitUntil, notification: {
      close, data: { kind: "call", callId: "other", createdAt: new Date(0).toISOString() },
    } });
    expect(waitUntil).not.toHaveBeenCalled();
  });
  it("forces registration.update on mount, focus, and visibility return so stale workers are evicted", () => {
    const source = readFileSync(join(process.cwd(), "src/components/push-notifications.tsx"), "utf8");
    expect(source).toContain("registration.update()");
    expect(source).toContain('document.addEventListener("visibilitychange", onVisibility)');
    expect(source).toContain('window.addEventListener("focus", onFocus)');
    expect(source).toContain('.getRegistration("/")');
  });

  it("never focuses the Fazer window from an in-page incoming-call notification click", () => {
    const source = readFileSync(join(process.cwd(), "src/features/chat/calls/call-island.tsx"), "utf8");
    expect(source).toContain("new Notification");
    expect(source).toContain("n.onclick = () =>");
    expect(source).not.toContain("window.focus()");
  });
});
