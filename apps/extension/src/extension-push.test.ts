import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ensureExtensionPushSubscription,
  handleExtensionPushPayload,
  isPushPayloadStale,
  unsubscribeExtensionPush,
  urlBase64ToUint8Array,
  type ExtensionPushPayload,
} from "./extension-push.ts";

function keyBytes(bytes: number[]): ArrayBuffer {
  return new Uint8Array(bytes).buffer;
}

function fakeSubscription(endpoint: string) {
  let unsubscribed = false;
  return {
    endpoint,
    getKey(name: string) {
      return name === "p256dh" ? keyBytes([1, 2, 3, 4]) : keyBytes([5, 6, 7, 8]);
    },
    async unsubscribe() {
      unsubscribed = true;
      return true;
    },
    wasUnsubscribed: () => unsubscribed,
  } as unknown as PushSubscription & { wasUnsubscribed(): boolean };
}

test("urlBase64ToUint8Array decodes URL-safe VAPID keys", () => {
  assert.deepEqual([...urlBase64ToUint8Array("AQID")], [1, 2, 3]);
  assert.deepEqual([...urlBase64ToUint8Array("-_8")], [251, 255]);
});

test("isPushPayloadStale applies 45 seconds to calls and 90 seconds to notifications", () => {
  const now = Date.parse("2026-01-01T00:02:00.000Z");
  const at = (msAgo: number) => new Date(now - msAgo).toISOString();
  assert.equal(isPushPayloadStale({ kind: "call", createdAt: at(44_999) }, now), false);
  assert.equal(isPushPayloadStale({ kind: "call", createdAt: at(45_001) }, now), true);
  assert.equal(isPushPayloadStale({ kind: "notification", createdAt: at(89_999) }, now), false);
  assert.equal(isPushPayloadStale({ kind: "notification", createdAt: at(90_001) }, now), true);
  assert.equal(isPushPayloadStale({ kind: "notification" }, now), false);
});

test("ensureExtensionPushSubscription creates and posts a subscription once", async () => {
  const subscription = fakeSubscription("https://push.example/sub-1");
  const posts: { url: string; body: Record<string, unknown>; credentials?: RequestCredentials }[] = [];
  const saved: string[] = [];
  let existing: PushSubscription | null = null;
  const pushManager = {
    async getSubscription() {
      return existing;
    },
    async subscribe() {
      existing = subscription;
      return subscription;
    },
  };
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    assert.equal(init?.redirect, "error");
    posts.push({ url: String(url), body: JSON.parse(String(init?.body)), credentials: init?.credentials });
    return new Response("{}", { status: 200 });
  }) as typeof fetch;

  const result = await ensureExtensionPushSubscription({
    pushManager,
    vapidPublicKey: "AQID",
    apiOrigin: "https://fazer.pro",
    fetchImpl,
    saveStoredEndpoint: (endpoint) => {
      if (endpoint) saved.push(endpoint);
    },
  });

  assert.deepEqual(result, { ok: true, status: "subscribed", endpoint: subscription.endpoint });
  assert.equal(posts.length, 1);
  assert.equal(posts[0].url, "https://fazer.pro/api/notifications/push/subscribe");
  assert.equal(posts[0].credentials, "include");
  assert.equal(posts[0].body.endpoint, subscription.endpoint);
  assert.equal(typeof (posts[0].body.keys as { p256dh?: string }).p256dh, "string");
  assert.deepEqual(saved, [subscription.endpoint]);

  posts.length = 0;
  const unchanged = await ensureExtensionPushSubscription({
    pushManager,
    vapidPublicKey: "AQID",
    apiOrigin: "https://fazer.pro",
    fetchImpl,
    storedEndpoint: subscription.endpoint,
    saveStoredEndpoint: (endpoint) => {
      if (endpoint) saved.push(endpoint);
    },
  });
  assert.deepEqual(unchanged, { ok: true, status: "unchanged", endpoint: subscription.endpoint });
  assert.equal(posts.length, 0, "an unchanged endpoint performs zero redundant network posts");
});

test("ensureExtensionPushSubscription returns unsupported without push manager or VAPID key", async () => {
  assert.deepEqual(
    await ensureExtensionPushSubscription({ pushManager: null, vapidPublicKey: "AQID", apiOrigin: "https://fazer.pro" }),
    { ok: false, reason: "unsupported" },
  );
  const pushManager = {
    async getSubscription() {
      return null;
    },
    async subscribe() {
      throw new Error("must not subscribe");
    },
  };
  assert.deepEqual(
    await ensureExtensionPushSubscription({ pushManager, vapidPublicKey: null, apiOrigin: "https://fazer.pro" }),
    { ok: false, reason: "unsupported" },
  );
});

test("unsubscribeExtensionPush deletes server state, unsubscribes locally, and clears storage", async () => {
  const subscription = fakeSubscription("https://push.example/sub-1");
  const deletes: { url: string; body: Record<string, unknown>; credentials?: RequestCredentials }[] = [];
  let cleared = 0;
  const result = await unsubscribeExtensionPush({
    pushManager: {
      async getSubscription() {
        return subscription;
      },
    },
    apiOrigin: "https://fazer.pro",
    fetchImpl: (async (url: string | URL, init?: RequestInit) => {
      deletes.push({ url: String(url), body: JSON.parse(String(init?.body)), credentials: init?.credentials });
      return new Response("{}", { status: 200 });
    }) as typeof fetch,
    clearStoredEndpoint: () => {
      cleared += 1;
    },
  });
  assert.deepEqual(result, { ok: true });
  assert.equal(deletes.length, 1);
  assert.equal(deletes[0].url, "https://fazer.pro/api/notifications/push/unsubscribe");
  assert.equal(deletes[0].credentials, "include");
  assert.equal(deletes[0].body.endpoint, subscription.endpoint);
  assert.equal(subscription.wasUnsubscribed(), true);
  assert.equal(cleared, 1);
});

test("handleExtensionPushPayload routes fresh payloads and drops stale replays", async () => {
  const events: string[] = [];
  const now = Date.parse("2026-01-01T00:00:30.000Z");
  const fresh = new Date(now - 1_000).toISOString();
  const callbacks = {
    now: () => now,
    onIncomingCallWake: (payload: ExtensionPushPayload) => {
      events.push(`call:${payload.callId}`);
    },
    onCallEnded: (payload: ExtensionPushPayload) => {
      events.push(`ended:${payload.callId}`);
    },
    onNotificationWake: (payload: ExtensionPushPayload) => {
      events.push(`notification:${payload.notificationId}`);
    },
  };
  const base = { title: "Fazer", body: "Update", createdAt: fresh };
  assert.equal(await handleExtensionPushPayload({ ...base, kind: "call", callId: "call-1" }, callbacks), "call");
  assert.equal(await handleExtensionPushPayload({ ...base, kind: "call-ended", callId: "call-1" }, callbacks), "call-ended");
  assert.equal(
    await handleExtensionPushPayload({ ...base, kind: "notification", notificationId: "n-1" }, callbacks),
    "notification",
  );
  assert.deepEqual(events, ["call:call-1", "ended:call-1", "notification:n-1"]);

  const stale = await handleExtensionPushPayload(
    { ...base, kind: "call", callId: "old", createdAt: new Date(now - 46_000).toISOString() },
    callbacks,
  );
  assert.equal(stale, "stale");
  assert.equal(events.length, 3);
});

test("handleExtensionPushPayload preserves assetSymbol and chain on notification wakeups", async () => {
  const received: ExtensionPushPayload[] = [];
  const now = Date.parse("2026-01-01T00:00:30.000Z");
  await handleExtensionPushPayload(
    {
      kind: "notification",
      notificationId: "dep-1",
      title: "Deposit Received",
      body: "+10 USDC received on Base",
      category: "payment",
      assetSymbol: "USDC",
      chain: "Base",
      createdAt: new Date(now - 1_000).toISOString(),
    },
    {
      now: () => now,
      onIncomingCallWake: () => {},
      onCallEnded: () => {},
      onNotificationWake: (payload) => {
        received.push(payload);
      },
    },
  );
  assert.equal(received.length, 1);
  assert.equal(received[0]?.assetSymbol, "USDC");
  assert.equal(received[0]?.chain, "Base");
});

test("delayed cleanup never rings or terminates an answered call", async () => {
  const events: string[] = [];
  const callbacks = {
    onIncomingCallWake: () => { events.push("ring"); },
    onCallEnded: () => { events.push("end"); },
    onCallAnswered: () => { events.push("dismiss"); },
    onNotificationWake: () => { events.push("notify"); },
  };
  const stale = { callId: "test", title: "", body: "", createdAt: new Date(0).toISOString() };
  for (const kind of ["call-answered", "call", "call-ended"] as const) {
    await handleExtensionPushPayload({ ...stale, kind }, callbacks);
  }
  assert.deepEqual(events, ["dismiss", "end"]);
});
