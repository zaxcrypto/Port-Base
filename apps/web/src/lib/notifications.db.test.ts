import { randomUUID } from "node:crypto";
import { count, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { notifications, pushSubscriptions, users } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import {
  deleteAllNotifications,
  listNotifications,
  markNotificationsRead,
  notify,
} from "./notifications";
import { disablePushSubscription, isPushEndpointEnabled, savePushSubscription } from "./push-notifications";
import { defaultNetworkMode } from "./network-mode";
import { subscribeWalletNotificationEvents, type WalletNotificationEvent } from "./wallet-events";

describeDb("notifications db", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;

  beforeAll(async () => {
    t = await freshDatabase();
  });

  afterAll(async () => {
    await t?.drop();
  });

  async function makeUser(label: string) {
    const id = randomUUID();
    await t.db.insert(users).values({
      id,
      name: label,
      email: `${id}@example.com`,
      emailVerified: true,
    });
    return id;
  }

  it("inserts notifications idempotently by dedupe_key and emits SSE unread counts", async () => {
    const userId = await makeUser("Alice");
    const events: WalletNotificationEvent[] = [];
    const unsubscribe = subscribeWalletNotificationEvents(userId, (evt) => events.push(evt));

    const first = await notify(t.db, {
      userId,
      type: "payment",
      title: "USDC Received",
      body: "Received 10.00 USDC from @bob on Arc Testnet.",
      dedupeKey: `test-dedupe:${userId}:1`,
    });
    const duplicate = await notify(t.db, {
      userId,
      type: "payment",
      title: "USDC Received",
      body: "Received 10.00 USDC from @bob on Arc Testnet.",
      dedupeKey: `test-dedupe:${userId}:1`,
    });

    unsubscribe();

    expect(first.created).toBe(true);
    expect(first.unreadCount).toBe(1);
    expect(duplicate).toEqual({ created: false, id: null });
    expect(events).toHaveLength(1);
    expect(events[0]?.unreadCount).toBe(1);
    // Every emitted event is stamped with the mode it was written in so cross-mode streams drop it.
    expect(events[0]?.networkMode).toBe(defaultNetworkMode());
  });

  it("coalesces burst chat notifications into one refreshed unread row", async () => {
    const userId = await makeUser("Chat Recipient");
    const conversationId = randomUUID();
    const input = {
      userId,
      type: "system" as const,
      title: "Dev",
      body: "sent you a message",
      dedupeKey: `chat-message:${conversationId}:${userId}`,
      replaceOnConflict: true,
      metadata: {
        category: "chat" as const,
        actionUrl: `/chat?conversation=${conversationId}`,
        actionLabel: "Open Chat",
        conversationId,
        sender: { name: "Dev", username: "dev", avatarUrl: null },
      },
    };

    const first = await notify(t.db, input);
    const second = await notify(t.db, { ...input, title: "Dev Updated" });
    const page = await listNotifications(t.db, { userId });

    expect(first.created).toBe(true);
    expect(second.created).toBe(true);
    expect(page.unreadCount).toBe(1);
    expect(page.notifications).toHaveLength(1);
    expect(page.notifications[0]?.title).toBe("Dev Updated");
    expect(page.notifications[0]?.metadata?.actionUrl).toBe(`/chat?conversation=${conversationId}`);
  });

  it("keeps both directions of a conversation isolated and never notifies the sender", async () => {
    const userA = await makeUser("SenderA");
    const userB = await makeUser("RecipientB");
    const conversationId = randomUUID();

    const aEvents: WalletNotificationEvent[] = [];
    const bEvents: WalletNotificationEvent[] = [];
    const unsubA = subscribeWalletNotificationEvents(userA, (e) => aEvents.push(e));
    const unsubB = subscribeWalletNotificationEvents(userB, (e) => bEvents.push(e));

    // A sends to B, mirrors POST /api/chat/conversations/[id]/messages.
    const ab = await notify(t.db, {
      userId: userB,
      type: "system",
      title: "SenderA",
      body: "sent you a message",
      dedupeKey: `chat-message:${conversationId}:${userB}`,
      replaceOnConflict: true,
      metadata: { category: "chat", conversationId, sender: { userId: userA, name: "SenderA" } },
    });
    // B replies, recipient-scoped dedupe key, so it can never rewrite B's own row.
    const ba = await notify(t.db, {
      userId: userA,
      type: "system",
      title: "RecipientB",
      body: "sent you a message",
      dedupeKey: `chat-message:${conversationId}:${userA}`,
      replaceOnConflict: true,
      metadata: { category: "chat", conversationId, sender: { userId: userB, name: "RecipientB" } },
    });
    unsubA();
    unsubB();

    expect(ab.created).toBe(true);
    expect(ba.created).toBe(true);

    const aPage = await listNotifications(t.db, { userId: userA });
    expect(aPage.totalCount).toBe(1);
    expect(aPage.unreadCount).toBe(1);
    expect(aPage.items[0]?.title).toBe("RecipientB");
    expect(aPage.items[0]?.metadata?.sender?.userId).toBe(userB);

    const bPage = await listNotifications(t.db, { userId: userB });
    expect(bPage.totalCount).toBe(1);
    expect(bPage.unreadCount).toBe(1);
    expect(bPage.items[0]?.title).toBe("SenderA");
    expect(bPage.items[0]?.metadata?.sender?.userId).toBe(userA);

    // Sender gets zero SSE/badge traffic for their own outgoing message.
    expect(aEvents).toEqual([{ unreadCount: 1, notificationId: ba.id, createdAt: expect.any(String), category: "chat", networkMode: expect.any(String) }]);
    expect(bEvents).toEqual([{ unreadCount: 1, notificationId: ab.id, createdAt: expect.any(String), category: "chat", networkMode: expect.any(String) }]);
  });

  it("blocks self-attributed chat and call notifications at the central guard", async () => {
    const userA = await makeUser("SelfActor");
    const conversationId = randomUUID();
    const events: WalletNotificationEvent[] = [];
    const unsub = subscribeWalletNotificationEvents(userA, (e) => events.push(e));

    const selfChat = await notify(t.db, {
      userId: userA,
      type: "system",
      title: "SelfActor",
      body: "sent you a message",
      dedupeKey: `self-chat:${randomUUID()}`,
      metadata: { category: "chat", conversationId, sender: { userId: userA, name: "SelfActor" } },
    });
    const selfCall = await notify(t.db, {
      userId: userA,
      type: "system",
      title: "Missed call",
      body: "Missed a voice call from SelfActor.",
      dedupeKey: `self-call:${randomUUID()}`,
      metadata: { category: "call", conversationId, sender: { userId: userA, name: "SelfActor" } },
    });
    // A payment notification with no self-actor must still be created normally.
    const legit = await notify(t.db, {
      userId: userA,
      type: "payment",
      title: "USDC Received",
      body: "Received 5.00 USDC.",
      dedupeKey: `self-legit:${randomUUID()}`,
      metadata: { category: "payment", sender: { userId: randomUUID(), name: "Payer" } },
    });
    unsub();

    expect(selfChat).toEqual({ created: false, id: null });
    expect(selfCall).toEqual({ created: false, id: null });
    expect(legit.created).toBe(true);
    expect(events).toHaveLength(1);

    const page = await listNotifications(t.db, { userId: userA });
    expect(page.totalCount).toBe(1);
    expect(page.items[0]?.title).toBe("USDC Received");
  });

  it("paginates strictly at 10 per page, filters by category, and marks single or all read", async () => {
    const userId = await makeUser("Bob");
    const otherUserId = await makeUser("Carol");
    const baseMs = Date.parse("2026-11-20T10:00:00.000Z");

    const types = ["payment", "security", "system"] as const;
    for (let i = 0; i < 23; i++) {
      await notify(t.db, {
        userId,
        type: types[i % 3]!,
        title: `Event ${i}`,
        body: `Body ${i}`,
        dedupeKey: `bob:${i}`,
        createdAt: new Date(baseMs + i * 1000),
      });
    }

    await notify(t.db, {
      userId: otherUserId,
      type: "system",
      title: "Other user",
      body: "Isolated",
      dedupeKey: `carol:1`,
    });

    // Requesting limit > 10 is strictly capped at 10
    const page1 = await listNotifications(t.db, { userId, page: 1, limit: 50, filter: "all" });
    expect(page1.unreadCount).toBe(23);
    expect(page1.page).toBe(1);
    expect(page1.pageSize).toBe(10);
    expect(page1.totalCount).toBe(23);
    expect(page1.totalPages).toBe(3);
    expect(page1.hasPrevious).toBe(false);
    expect(page1.hasNext).toBe(true);
    expect(page1.items).toHaveLength(10);
    expect(page1.items[0]?.title).toBe("Event 22");
    expect(page1.items[9]?.title).toBe("Event 13");

    const page3 = await listNotifications(t.db, { userId, page: 3, filter: "all" });
    expect(page3.page).toBe(3);
    expect(page3.hasPrevious).toBe(true);
    expect(page3.hasNext).toBe(false);
    expect(page3.items.map((n) => n.title)).toEqual(["Event 2", "Event 1", "Event 0"]);

    // Filter accuracy across payments, security, people
    const payments = await listNotifications(t.db, { userId, filter: "payments" });
    expect(payments.totalCount).toBe(8);
    expect(payments.items.every((n) => n.type === "payment")).toBe(true);

    const security = await listNotifications(t.db, { userId, filter: "security" });
    expect(security.totalCount).toBe(8);
    expect(security.items.every((n) => n.type === "security")).toBe(true);

    const people = await listNotifications(t.db, { userId, filter: "people" });
    expect(people.totalCount).toBe(7);
    expect(people.items.every((n) => n.type === "system")).toBe(true);

    const readOne = await markNotificationsRead(t.db, {
      userId,
      target: { id: page1.items[0]!.id },
    });
    expect(readOne.unreadCount).toBe(22);

    const readAll = await markNotificationsRead(t.db, {
      userId,
      target: { all: true },
    });
    expect(readAll.unreadCount).toBe(0);

    const otherPage = await listNotifications(t.db, { userId: otherUserId });
    expect(otherPage.unreadCount).toBe(1);
  });

  it("permanently deletes only the authenticated user's notifications", async () => {
    const userA = await makeUser("DeleteA");
    const userB = await makeUser("DeleteB");

    for (let i = 0; i < 3; i++) {
      await notify(t.db, {
        userId: userA,
        type: "payment",
        title: `A-${i}`,
        body: "body",
        dedupeKey: `del-a:${i}`,
      });
    }
    await notify(t.db, {
      userId: userB,
      type: "security",
      title: "B-0",
      body: "body",
      dedupeKey: `del-b:0`,
    });

    const events: WalletNotificationEvent[] = [];
    const unsub = subscribeWalletNotificationEvents(userA, (e) => events.push(e));
    const res = await deleteAllNotifications(t.db, userA);
    unsub();

    expect(res).toEqual({ deletedCount: 3, unreadCount: 0 });
    expect(events).toEqual([{ unreadCount: 0, networkMode: expect.any(String), cleared: true }]);

    const aPage = await listNotifications(t.db, { userId: userA });
    expect(aPage.totalCount).toBe(0);
    expect(aPage.items).toEqual([]);

    const bPage = await listNotifications(t.db, { userId: userB });
    expect(bPage.totalCount).toBe(1);
    expect(bPage.items[0]?.title).toBe("B-0");
  });

  it("enforces the strict 100-notification FIFO rolling cap per user", async () => {
    const userId = await makeUser("CappedUser");
    const baseMs = Date.parse("2026-11-21T00:00:00.000Z");

    for (let i = 1; i <= 101; i++) {
      await notify(t.db, {
        userId,
        type: "payment",
        title: `Notif #${i}`,
        body: `Body #${i}`,
        dedupeKey: `cap:${userId}:${i}`,
        createdAt: new Date(baseMs + i * 1000),
      });
    }

    const [rowCount] = await t.db
      .select({ total: count() })
      .from(notifications)
      .where(eq(notifications.userId, userId));
    expect(Number(rowCount?.total ?? 0)).toBe(100);

    const firstPage = await listNotifications(t.db, { userId, page: 1 });
    expect(firstPage.totalCount).toBe(100);
    expect(firstPage.totalPages).toBe(10);
    expect(firstPage.items[0]?.title).toBe("Notif #101");

    const lastPage = await listNotifications(t.db, { userId, page: 10 });
    expect(lastPage.items[9]?.title).toBe("Notif #2");
  });

  it("persists one enabled push subscription per endpoint and disables it per user", async () => {
    const userId = await makeUser("Push User");
    const endpoint = `https://push.example.test/${randomUUID()}`;

    await savePushSubscription(t.db, {
      userId,
      endpoint,
      p256dh: "public-key-material",
      auth: "auth-secret-material",
      userAgent: "Vitest",
    });
    const updated = await savePushSubscription(t.db, {
      userId,
      endpoint,
      p256dh: "rotated-public-key",
      auth: "rotated-auth-secret",
      userAgent: "Vitest",
    });

    const rows = await t.db.select().from(pushSubscriptions);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBe(updated?.id);
    expect(rows[0]?.p256dh).toBe("rotated-public-key");
    await expect(isPushEndpointEnabled(t.db, { userId, endpoint })).resolves.toBe(true);

    await disablePushSubscription(t.db, { userId, endpoint });
    await expect(isPushEndpointEnabled(t.db, { userId, endpoint })).resolves.toBe(false);
  });
  it("isolates mainnet and testnet notifications end to end", async () => {
    const userId = await makeUser("Mode Split");
    const events: WalletNotificationEvent[] = [];
    const unsubscribe = subscribeWalletNotificationEvents(userId, (evt) => events.push(evt));

    await notify(t.db, {
      userId,
      networkMode: "mainnet",
      type: "payment",
      title: "Mainnet Deposit",
      body: "mainnet",
      dedupeKey: `test-mode:${userId}:main`,
    });
    await notify(t.db, {
      userId,
      networkMode: "testnet",
      type: "payment",
      title: "Testnet Deposit",
      body: "testnet",
      dedupeKey: `test-mode:${userId}:t1`,
    });
    await notify(t.db, {
      userId,
      networkMode: "testnet",
      type: "payment",
      title: "Testnet Deposit 2",
      body: "testnet",
      dedupeKey: `test-mode:${userId}:t2`,
    });

    const mainPage = await listNotifications(t.db, { userId, networkMode: "mainnet" });
    const testPage = await listNotifications(t.db, { userId, networkMode: "testnet" });
    expect(mainPage.unreadCount).toBe(1);
    expect(mainPage.items.map((i) => i.title)).toEqual(["Mainnet Deposit"]);
    expect(testPage.unreadCount).toBe(2);
    expect(testPage.items.map((i) => i.title).sort()).toEqual(["Testnet Deposit", "Testnet Deposit 2"]);

    // Every SSE event carries the mode of the row it was counted from.
    expect(events.map((evt) => evt.networkMode).sort()).toEqual(["mainnet", "testnet", "testnet"]);

    // Marking all testnet rows read zeroes only the testnet bucket and stamps the event testnet.
    const marked = await markNotificationsRead(t.db, { userId, target: { all: true }, networkMode: "testnet" });
    expect(marked.unreadCount).toBe(0);
    expect(events.at(-1)).toMatchObject({ unreadCount: 0, networkMode: "testnet" });
    expect((await listNotifications(t.db, { userId, networkMode: "mainnet" })).unreadCount).toBe(1);

    // Deleting all mainnet rows never touches testnet, and the zero event is mode-stamped too.
    const deleted = await deleteAllNotifications(t.db, userId, "mainnet");
    expect(deleted.deletedCount).toBe(1);
    expect(events.at(-1)).toMatchObject({ unreadCount: 0, networkMode: "mainnet" });
    expect((await listNotifications(t.db, { userId, networkMode: "mainnet" })).totalCount).toBe(0);
    expect((await listNotifications(t.db, { userId, networkMode: "testnet" })).totalCount).toBe(2);

    unsubscribe();
  });
});
