import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearChatCaches,
  inboxRowToConversation,
  readChatCacheUserId,
  readInboxCache,
  writeChatCacheUserId,
  writeInboxCache,
} from "./inbox-cache";
import type { ChatConversation } from "./types";

/** Minimal Map-backed Storage, the module only touches getItem/setItem/removeItem/key/length. */
const makeStorage = () => {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    _map: map,
  } as unknown as Storage & { _map: Map<string, string> };
};

const conv = (id: string, extra: Partial<ChatConversation> = {}): ChatConversation => ({
  id,
  friend: { id: `u-${id}`, userId: `u-${id}`, name: `Name ${id}`, handle: `@h${id}`, avatar: "a.png" },
  lastMessage: `preview-${id}`,
  lastMessageTime: "15:00",
  lastMessageAtIso: "2026-11-24T15:00:00.000Z",
  unreadCount: 2,
  isPinned: false,
  messages: [{ id: "m1", senderId: "x", text: "secret body", timestamp: "15:00", isOutgoing: false }],
  messagesLoaded: true,
  ...extra,
});

describe("inbox-cache", () => {
  let store: ReturnType<typeof makeStorage>;

  beforeEach(() => {
    store = makeStorage();
    vi.stubGlobal("window", { localStorage: store });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("round-trips inbox rows for the same userId and strips message bodies", () => {
    writeChatCacheUserId("u1");
    writeInboxCache("u1", [conv("c1"), conv("c2")]);
    expect(readChatCacheUserId()).toBe("u1");
    const rows = readInboxCache("u1");
    expect(rows).toHaveLength(2);
    expect(rows![0].lastMessage).toBe("preview-c1");
    // Only display fields persist, the cache never stores a message list.
    expect("messages" in rows![0]).toBe(false);
  });

  it("scopes rows by userId, another account reads nothing", () => {
    writeInboxCache("u1", [conv("c1")]);
    expect(readInboxCache("u2")).toBeNull();
  });

  it("drops malformed payloads and rows without id/friend", () => {
    store._map.set("fazer.chat.inbox.v1:u1", "not-json{");
    expect(readInboxCache("u1")).toBeNull();
    store._map.set(
      "fazer.chat.inbox.v1:u1",
      JSON.stringify({ at: Date.now(), rows: [{ id: "ok", friend: { name: "A" } }, { nope: true }, null] }),
    );
    const rows = readInboxCache("u1");
    expect(rows).toHaveLength(1);
    expect(rows![0].id).toBe("ok");
  });

  it("expires rows older than 7 days", () => {
    store._map.set(
      "fazer.chat.inbox.v1:u1",
      JSON.stringify({ at: Date.now() - 8 * 24 * 60 * 60 * 1000, rows: [conv("c1")] }),
    );
    expect(readInboxCache("u1")).toBeNull();
  });

  it("caps stored rows at 30", () => {
    writeInboxCache("u1", Array.from({ length: 35 }, (_, i) => conv(`c${i}`)));
    expect(readInboxCache("u1")).toHaveLength(30);
  });

  it("inboxRowToConversation reseeds with an empty, unloaded thread", () => {
    const seeded = inboxRowToConversation({
      id: "c1",
      friend: conv("c1").friend,
      lastMessage: "hi",
      lastMessageTime: "15:00",
    });
    expect(seeded.messages).toEqual([]);
    expect(seeded.messagesLoaded).toBe(false);
    expect(seeded.lastMessage).toBe("hi");
  });

  it("clearChatCaches removes only chat keys (sign-out safety)", () => {
    writeChatCacheUserId("u1");
    writeInboxCache("u1", [conv("c1")]);
    writeInboxCache("u2", [conv("c2")]);
    store._map.set("fazer_demo_wallet_created", "1");
    clearChatCaches();
    expect(readChatCacheUserId()).toBeNull();
    expect(readInboxCache("u1")).toBeNull();
    expect(readInboxCache("u2")).toBeNull();
    expect(store._map.get("fazer_demo_wallet_created")).toBe("1");
  });
});
