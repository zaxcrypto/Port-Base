import { describe, expect, it, vi } from "vitest";
import type { EncryptedPendingOutboxRecord } from "@/lib/chat-keystore";
import type { ApiMessageEnvelope } from "./conversation-map";
import {
  dedupeKeyed,
  fetchMessagePage,
  loadFirstMessagePage,
  MESSAGE_LOAD_TIMEOUT_MS,
  MESSAGE_PIPELINE_TIMEOUT_MS,
  shouldRetryFirstPageLoad,
  THREAD_LOAD_WATCHDOG_MS,
  threadLoadingTimedOut,
  withThreadLoadError,
  withTimeout,
} from "./thread-load";
import type { ChatConversation, ChatMessage } from "./types";

const CONV_ID = "6347b3da-9da5-44eb-892d-a96a047079bf";

const envelope = (id: string, extra: Partial<ApiMessageEnvelope> = {}): ApiMessageEnvelope => ({
  id,
  conversationId: CONV_ID,
  senderId: "peer-user-id",
  kind: "text",
  ciphertext: "ciphertext",
  iv: "iv",
  senderKeyVersion: 1,
  recipientKeyVersion: 1,
  createdAt: "2026-11-20T15:00:00.000Z",
  ...extra,
});

const chatMessage = (id: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  senderId: "peer-user-id",
  kind: "text",
  text: `m-${id}`,
  timestamp: "15:00",
  createdAtIso: "2026-11-20T15:00:00.000Z",
  isOutgoing: false,
  ...extra,
});

const conv = (extra: Partial<ChatConversation> = {}): ChatConversation => ({
  id: CONV_ID,
  friend: { id: "peer-user-id", userId: "peer-user-id", name: "Peer", handle: "@peer", avatar: "a.png" },
  lastMessage: "hi",
  lastMessageTime: "15:00",
  messages: [],
  ...extra,
});

const jsonResponse = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" }, ...init });

const pendingRecord = (clientId: string): EncryptedPendingOutboxRecord => ({
  clientId,
  userId: "me",
  conversationId: CONV_ID,
  peerUserId: "peer-user-id",
  kind: "text",
  ciphertext: "c",
  iv: "i",
  createdAt: "2026-11-20T15:00:00.000Z",
});

const friend = conv().friend;
const baseDeps = {
  loadPending: async () => [] as EncryptedPendingOutboxRecord[],
  decryptEnvelope: async (env: ApiMessageEnvelope) => chatMessage(env.id),
  decryptPending: async () => [] as ChatMessage[],
};

describe("fetchMessagePage", () => {
  it("returns messages and nextCursor on success", async () => {
    let capturedUrl = "";
    const fetchImpl = vi.fn(async (url: unknown) => {
      capturedUrl = String(url);
      return jsonResponse({ messages: [envelope("m1")], nextCursor: "cursor-1" });
    });
    const page = await fetchMessagePage(CONV_ID, { fetchImpl: fetchImpl as typeof fetch });
    expect(page.messages).toHaveLength(1);
    expect(page.nextCursor).toBe("cursor-1");
    expect(capturedUrl).toContain(`/api/chat/conversations/${CONV_ID}/messages?`);
  });

  it("rejects when the fetch rejects (network error)", async () => {
    const fetchImpl = vi.fn(async () => Promise.reject(new Error("socket hangup")));
    await expect(fetchMessagePage(CONV_ID, { fetchImpl: fetchImpl as typeof fetch })).rejects.toThrow();
  });

  it("rejects on a non-OK status so a 502 becomes a load error, not a skeleton", async () => {
    const fetchImpl = vi.fn(async () => new Response("bad gateway", { status: 502 }));
    await expect(fetchMessagePage(CONV_ID, { fetchImpl: fetchImpl as typeof fetch })).rejects.toThrow(/502/);
  });

  it("rejects on a 200 with a non-JSON body (proxy error pages)", async () => {
    const fetchImpl = vi.fn(async () => new Response("<html>oops</html>", { status: 200 }));
    await expect(fetchMessagePage(CONV_ID, { fetchImpl: fetchImpl as typeof fetch })).rejects.toThrow();
  });

  it("rejects on a JSON body without a messages array", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ error: { code: "X" } }));
    await expect(fetchMessagePage(CONV_ID, { fetchImpl: fetchImpl as typeof fetch })).rejects.toThrow(/Invalid messages/);
  });

  it("aborts a hung fetch after timeoutMs", async () => {
    const fetchImpl = vi.fn(
      (_url: unknown, init?: { signal?: AbortSignal }) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("The operation was aborted", "AbortError")),
          );
        }),
    );
    await expect(
      fetchMessagePage(CONV_ID, { timeoutMs: 15, fetchImpl: fetchImpl as unknown as typeof fetch }),
    ).rejects.toThrow();
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("passes the before cursor through to the query string", async () => {
    let capturedUrl = "";
    const fetchImpl = vi.fn(async (url: unknown) => {
      capturedUrl = String(url);
      return jsonResponse({ messages: [], nextCursor: null });
    });
    await fetchMessagePage(CONV_ID, { before: "abc", fetchImpl: fetchImpl as typeof fetch });
    expect(capturedUrl).toContain("before=abc");
  });
});

describe("loadFirstMessagePage", () => {
  it("decrypts the page and keeps unmatched pending records", async () => {
    const dropped: string[] = [];
    const deps = {
      ...baseDeps,
      fetchImpl: (async () => jsonResponse({ messages: [envelope("m1"), envelope("m2", { clientId: "dup" })], nextCursor: null })) as typeof fetch,
      loadPending: async () => [pendingRecord("dup"), pendingRecord("still-pending")],
      decryptEnvelope: async (env: ApiMessageEnvelope) => chatMessage(env.id, { clientId: env.clientId ?? undefined }),
      decryptPending: async (recs: EncryptedPendingOutboxRecord[]) => recs.map((r) => chatMessage(`pending-${r.clientId}`, { clientId: r.clientId })),
      dropPending: async (clientId: string) => {
        dropped.push(clientId);
      },
    };
    const page = await loadFirstMessagePage({ conversationId: CONV_ID, userId: "me", friend, deps });
    expect(page.decrypted.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(page.pendingMsgs.map((m) => m.id)).toEqual(["pending-still-pending"]);
    expect(dropped).toEqual(["dup"]);
  });

  it("tolerates a failing outbox read (degrades to no pending)", async () => {
    const page = await loadFirstMessagePage({
      conversationId: CONV_ID,
      userId: "me",
      friend,
      deps: {
        ...baseDeps,
        fetchImpl: (async () => jsonResponse({ messages: [], nextCursor: null })) as typeof fetch,
        loadPending: async () => Promise.reject(new Error("IDB closed")),
      },
    });
    expect(page.decrypted).toEqual([]);
    expect(page.pendingMsgs).toEqual([]);
  });

  it("propagates a decrypt throw so the caller can mark the thread errored", async () => {
    await expect(
      loadFirstMessagePage({
        conversationId: CONV_ID,
        userId: "me",
        friend,
        deps: {
          ...baseDeps,
          fetchImpl: (async () => jsonResponse({ messages: [envelope("m1")], nextCursor: null })) as typeof fetch,
          decryptEnvelope: async () => Promise.reject(new Error("decrypt failed")),
        },
      }),
    ).rejects.toThrow("decrypt failed");
  });

  it("propagates page-fetch failures to the caller", async () => {
    await expect(
      loadFirstMessagePage({
        conversationId: CONV_ID,
        userId: "me",
        friend,
        deps: { ...baseDeps, fetchImpl: (async () => new Response("x", { status: 500 })) as typeof fetch },
      }),
    ).rejects.toThrow();
  });
});

describe("shouldRetryFirstPageLoad", () => {
  it("is false until the user id resolves (the silent-bail window)", () => {
    expect(shouldRetryFirstPageLoad([conv()], CONV_ID, null)).toBe(false);
  });

  it("is false while the conversation row is missing from the list", () => {
    expect(shouldRetryFirstPageLoad([], CONV_ID, "me")).toBe(false);
  });

  it("is true once both the uid and the conversation exist and nothing loaded yet", () => {
    expect(shouldRetryFirstPageLoad([conv()], CONV_ID, "me")).toBe(true);
  });

  it("is false once loaded, errored, idle, or for optimistic opening- ids", () => {
    expect(shouldRetryFirstPageLoad([conv({ messagesLoaded: true })], CONV_ID, "me")).toBe(false);
    expect(shouldRetryFirstPageLoad([conv({ messagesLoadError: true })], CONV_ID, "me")).toBe(false);
    expect(shouldRetryFirstPageLoad([conv()], null, "me")).toBe(false);
    expect(shouldRetryFirstPageLoad([conv({ id: "opening-peer" })], "opening-peer", "me")).toBe(false);
  });
});

describe("withThreadLoadError", () => {
  it("flags only the target conversation", () => {
    const other = conv({ id: "other-id" });
    const next = withThreadLoadError([conv(), other], CONV_ID, true);
    expect(next.find((c) => c.id === CONV_ID)?.messagesLoadError).toBe(true);
    expect(next.find((c) => c.id === "other-id")?.messagesLoadError).toBeUndefined();
  });
});

describe("dedupeKeyed", () => {
  it("collapses concurrent calls into one factory run", async () => {
    const map = new Map<string, Promise<void>>();
    const factory = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
    const a = dedupeKeyed(map, "k", factory);
    const b = dedupeKeyed(map, "k", factory);
    expect(factory).toHaveBeenCalledOnce();
    await Promise.all([a, b]);
  });

  it("frees the slot after settle so a later call reruns", async () => {
    const map = new Map<string, Promise<void>>();
    const factory = vi.fn(async () => {});
    await dedupeKeyed(map, "k", factory);
    await dedupeKeyed(map, "k", factory);
    expect(factory).toHaveBeenCalledTimes(2);
  });

  it("frees the slot after a rejection so retries are possible", async () => {
    const map = new Map<string, Promise<void>>();
    const factory = vi.fn(async () => Promise.reject(new Error("boom")));
    await dedupeKeyed(map, "k", factory).catch(() => {});
    // Let the .finally cleanup settle.
    await new Promise((r) => setTimeout(r, 0));
    await dedupeKeyed(map, "k", vi.fn(async () => {}));
    expect(factory).toHaveBeenCalledOnce();
  });
});

describe("withTimeout", () => {
  it("resolves with the work value when it settles in time", async () => {
    const value = await withTimeout(Promise.resolve(42), 50, "too slow");
    expect(value).toBe(42);
  });

  it("rejects with the timeout message when the work never settles", async () => {
    // A promise that never resolves is exactly the stalled-decryption deadlock shape.
    const never = new Promise<number>(() => {});
    await expect(withTimeout(never, 20, "pipeline stuck")).rejects.toThrow("pipeline stuck");
  });

  it("rejects with the underlying error when the work fails first", async () => {
    await expect(withTimeout(Promise.reject(new Error("network down")), 50, "too slow")).rejects.toThrow(
      "network down",
    );
  });

  it("settles the race even when the underlying promise hangs forever, freeing retry", async () => {
    // Regression guard for the dedupe deadlock: the race promise must settle (reject) so
    // the dedupe slot frees and a retry can start a fresh run.
    const never = new Promise<void>(() => {});
    const raced = withTimeout(never, 10, "stuck");
    const settled = await Promise.race([
      raced.then(
        () => "resolved",
        () => "rejected",
      ),
      new Promise<string>((r) => setTimeout(() => r("still-pending"), 100)),
    ]);
    expect(settled).toBe("rejected");
  });
});

describe("threadLoadingTimedOut", () => {
  it("is false when not loading at all", () => {
    expect(threadLoadingTimedOut(null, 5_000_000)).toBe(false);
  });

  it("is false inside the watchdog window and true at and past it", () => {
    const startedAt = 1_000_000;
    expect(threadLoadingTimedOut(startedAt, startedAt)).toBe(false);
    expect(threadLoadingTimedOut(startedAt, startedAt + THREAD_LOAD_WATCHDOG_MS - 1)).toBe(false);
    expect(threadLoadingTimedOut(startedAt, startedAt + THREAD_LOAD_WATCHDOG_MS)).toBe(true);
    expect(threadLoadingTimedOut(startedAt, startedAt + THREAD_LOAD_WATCHDOG_MS * 3)).toBe(true);
  });

  it("the watchdog window sits above the fetch timeout so slow-but-alive loads are not cut", () => {
    expect(THREAD_LOAD_WATCHDOG_MS).toBeGreaterThanOrEqual(MESSAGE_LOAD_TIMEOUT_MS);
    expect(MESSAGE_PIPELINE_TIMEOUT_MS).toBeGreaterThan(MESSAGE_LOAD_TIMEOUT_MS);
  });
});
