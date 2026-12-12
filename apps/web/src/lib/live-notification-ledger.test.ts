import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  claimLiveNotificationEmission,
  isLiveNotificationFresh,
  LIVE_NOTIFICATION_SEEN_KEY,
  MAX_LIVE_NOTIFICATION_SEEN_IDS,
  readLiveNotificationSeenIds,
  rememberLiveNotificationKeys,
} from "./live-notification-ledger";

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key: string) => data.get(key) ?? null,
    key: (index: number) => [...data.keys()][index] ?? null,
    removeItem: (key: string) => {
      data.delete(key);
    },
    setItem: (key: string, value: string) => {
      data.set(key, String(value));
    },
  } as Storage;
}

describe("live notification ledger", () => {
  it("claims an occurrence once, suppresses replay, and bounds the ledger to 500 keys", () => {
    const store = memoryStorage();
    const nowMs = Date.parse("2026-11-29T12:00:00.000Z");
    const fresh = new Date(nowMs - 1_000).toISOString();
    const refreshed = new Date(nowMs - 500).toISOString();

    expect(claimLiveNotificationEmission({ id: "n-1", createdAt: fresh, nowMs, store })).toBe(true);
    expect(claimLiveNotificationEmission({ id: "n-1", createdAt: fresh, nowMs, store })).toBe(false);
    // A coalesced row refreshed for a genuinely new message is a new live occurrence.
    expect(claimLiveNotificationEmission({ id: "n-1", createdAt: refreshed, nowMs, store })).toBe(true);
    expect(claimLiveNotificationEmission({ id: "n-1", createdAt: refreshed, nowMs, store })).toBe(false);

    rememberLiveNotificationKeys(Array.from({ length: 510 }, (_, index) => `n-${index}`), store);
    const ids = readLiveNotificationSeenIds(store);
    expect(ids).toHaveLength(MAX_LIVE_NOTIFICATION_SEEN_IDS);
    expect(ids[0]).toBe("n-10");
    expect(ids.at(-1)).toBe("n-509");
    expect(JSON.parse(store.getItem(LIVE_NOTIFICATION_SEEN_KEY) ?? "[]")).toHaveLength(500);
  });

  it("uses 90s freshness for general rows and 45s for incoming calls", () => {
    const nowMs = Date.parse("2026-11-29T12:00:00.000Z");
    expect(isLiveNotificationFresh({ createdAt: new Date(nowMs - 90_000).toISOString(), nowMs })).toBe(true);
    expect(isLiveNotificationFresh({ createdAt: new Date(nowMs - 90_001).toISOString(), nowMs })).toBe(false);
    expect(
      isLiveNotificationFresh({ createdAt: new Date(nowMs - 45_000).toISOString(), category: "call", nowMs }),
    ).toBe(true);
    expect(
      isLiveNotificationFresh({ createdAt: new Date(nowMs - 45_001).toISOString(), category: "call", nowMs }),
    ).toBe(false);
  });

  it("ledgers stale ids without emitting them so reloads cannot replay them", () => {
    const store = memoryStorage();
    const nowMs = Date.parse("2026-11-29T12:00:00.000Z");
    const stale = new Date(nowMs - 120_000).toISOString();
    expect(claimLiveNotificationEmission({ id: "stale-1", createdAt: stale, nowMs, store })).toBe(false);
    expect(readLiveNotificationSeenIds(store)).toContain(`stale-1:${stale}`);
    expect(claimLiveNotificationEmission({ id: "stale-1", createdAt: stale, nowMs, store })).toBe(false);
  });

  it("server push dispatch and the service worker both carry stale-replay suppression", () => {
    const notificationsSource = readFileSync(new URL("./notifications.ts", import.meta.url), "utf8");
    expect(notificationsSource).toContain("Date.now() - effectiveCreatedAt.getTime() <= 90_000");
    expect(notificationsSource).toContain("createdAt: effectiveCreatedAt.toISOString()");
    const workerSource = readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8");
    expect(workerSource).toContain("payload.kind === \"call\" && ageMs > 45_000");
    expect(workerSource).toContain("payload.kind !== \"call\" && ageMs > 90_000");
  });

  it("SSE ingestion and list refreshes both check freshness before replaying", () => {
    const liveWalletSource = readFileSync(new URL("./use-live-wallet.ts", import.meta.url), "utf8");
    expect(liveWalletSource).toContain("claimLiveNotificationEmission({");
    expect(liveWalletSource).toContain("createdAt: payload.createdAt");
    expect(liveWalletSource).toContain("if (shouldEmitLive)");

    const notificationsHookSource = readFileSync(new URL("./use-notifications.ts", import.meta.url), "utf8");
    expect(notificationsHookSource).toContain("isLiveNotificationFresh({ createdAt: payload.createdAt, category: payload.category })");
    expect(notificationsHookSource).toContain("rememberLiveNotificationKeys(data.items.map((item) => liveNotificationOccurrenceKey(item.id, item.createdAt)))");
  });

  it("terminal call pushes carry their terminal timestamp for delayed stale replay checks", () => {
    const callsSource = readFileSync(new URL("./chat-calls.ts", import.meta.url), "utf8");
    expect(callsSource).toContain("createdAt: (call.endedAt ?? call.createdAt).toISOString()");
    expect(callsSource).toContain('category: "call"');
  });
});
