import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  initialThreadState,
  mapApiConversation,
  parseConversationsResponse,
  type ApiConversationRow,
} from "./conversation-map";
import type { ChatMessage } from "./types";

/** Realistic row as `GET /api/chat/conversations` builds it (hydrated peer + flags). */
const row = (extra: Partial<ApiConversationRow> = {}): ApiConversationRow => ({
  id: "6347b3da-9da5-44eb-892d-a96a047079bf",
  friend: {
    id: "peer-user-id",
    userId: "peer-user-id",
    name: "Peer Name",
    handle: "@peer",
    avatar: "https://example.invalid/avatar.png",
    isVerified: true,
    isOnline: false,
    lastSeenAt: null,
    activeKeyVersion: 1,
    fingerprint: "ab".repeat(16),
    publicKeys: {},
    isBlocked: false,
  },
  isPinned: false,
  isMuted: false,
  isArchived: false,
  isLocked: false,
  autoDeleteSeconds: null,
  unreadCount: 0,
  lastMessageAt: "2026-11-20T15:25:28.113Z",
  latestMessage: null,
  ...extra,
});

const decrypted = (iso: string): ChatMessage => ({
  id: "m-1",
  senderId: "peer-user-id",
  kind: "system",
  text: "Security code with Peer Name changed.",
  timestamp: "15:25",
  createdAtIso: iso,
  isOutgoing: false,
});

describe("parseConversationsResponse", () => {
  it("returns rows for a realistic response", () => {
    const body = { conversations: [row()] };
    const rows = parseConversationsResponse(body);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe("6347b3da-9da5-44eb-892d-a96a047079bf");
  });

  it("throws on a malformed payload instead of silently emptying the inbox", () => {
    for (const bad of [null, {}, { conversations: "x" }, { conversations: [{}] }, { conversations: [null] }]) {
      expect(() => parseConversationsResponse(bad)).toThrow(TypeError);
    }
  });
});

describe("mapApiConversation", () => {
  it("keeps a cleared/hidden-message conversation visible in the inbox", () => {
    // Regression: a conv whose visible messages are all cleared still arrives with
    // latestMessage: null, it must map to an inbox row, never be dropped.
    const conv = mapApiConversation(row({ latestMessage: null }), undefined, null, []);
    expect(conv.id).toBe(row().id);
    expect(conv.messages).toHaveLength(0);
    expect(conv.lastMessage).toBe("Start an encrypted chat");
    expect(conv.isArchived).toBe(false);
    expect(conv.isLocked).toBe(false);
  });

  it("maps a row with a decrypted latest message", () => {
    const conv = mapApiConversation(row(), undefined, decrypted("2026-11-20T15:25:28.113Z"), []);
    expect(conv.messages).toHaveLength(1);
    expect(conv.lastMessage).toContain("Security code");
    expect(conv.lastMessageAtIso).toBe("2026-11-20T15:25:28.113Z");
    expect(conv.messagesLoaded).toBe(false);
  });

  it("preserves cached messages and pending outbox on refresh", () => {
    const prev = mapApiConversation(row(), undefined, decrypted("2026-11-20T15:25:28.113Z"), []);
    const older = { ...decrypted("2026-11-20T15:05:13.523Z"), id: "m-0" };
    const cached = { ...prev, messagesLoaded: true, messages: [...prev.messages, older] };
    const pending = { ...decrypted("2026-11-20T16:00:00.000Z"), id: "m-9", clientId: "c-1", isOutgoing: true, senderId: "me" };
    const conv = mapApiConversation(row(), cached, null, [pending]);
    expect(conv.messagesLoaded).toBe(true);
    expect(conv.messages).toHaveLength(3);
    expect(conv.lastMessage).toBe("Security code with Peer Name changed.");
  });

  it("keeps messages, messagesLoaded and nextCursor across refreshConversations rebuilds", () => {
    const prev = mapApiConversation(row(), undefined, decrypted("2026-11-20T15:25:28.113Z"), []);
    const older = { ...decrypted("2026-11-20T15:05:13.523Z"), id: "m-0" };
    const cached = {
      ...prev,
      messagesLoaded: true,
      nextCursor: "cursor-page-2",
      messages: [...prev.messages, older],
    };
    const newest = { ...decrypted("2026-11-21T10:00:00.000Z"), id: "m-2" };
    const fresh = mapApiConversation(
      row({ lastMessageAt: "2026-11-21T10:00:00.000Z" }),
      cached,
      newest,
      [],
    );
    expect(fresh.messagesLoaded).toBe(true);
    expect(fresh.nextCursor).toBe("cursor-page-2");
    expect(fresh.messages.length).toBeGreaterThanOrEqual(3);
  });

  it("does not let a latestMessage preview mark the first page as loaded", () => {
    const conv = mapApiConversation(row(), undefined, decrypted("2026-11-20T15:25:28.113Z"), []);
    expect(conv.messages).toHaveLength(1); // seeded preview row
    expect(conv.messagesLoaded).toBe(false);
    expect(conv.nextCursor).toBeUndefined();
  });

  it("renders call log text instead of security code notice when latestMessage carries call metadata", () => {
    const callSystemMsg: ChatMessage = {
      id: "m-call-1",
      senderId: "peer-user-id",
      kind: "system",
      text: "",
      timestamp: "08:26",
      createdAtIso: "2026-12-20T02:56:00.000Z",
      isOutgoing: false,
      call: {
        id: "11111111-1111-1111-1111-111111111111",
        status: "declined",
        callerId: "peer-user-id",
        calleeId: "me-user-id",
        durationSec: null,
        endReason: null,
      },
    };
    const conv = mapApiConversation(row(), undefined, callSystemMsg, []);
    expect(conv.lastMessage).toBe("Call declined");
    expect(conv.lastMessage).not.toContain("Security code");
  });

  it("hydrates call metadata on latestMessage in GET /api/chat/conversations", () => {
    const routeSrc = readFileSync(
      new URL("../../app/api/chat/conversations/route.ts", import.meta.url),
      "utf8",
    );
    expect(routeSrc).toContain("callId: chatMessages.callId");
    expect(routeSrc).toContain("database.select().from(chatCalls).where(inArray(chatCalls.id, callIds))");
    expect(routeSrc).toContain("call: latest.callId && callById.has(latest.callId) ? callInfo(callById.get(latest.callId)!) : null");
  });
});

describe("initialThreadState", () => {
  it("stays loading while the first page is unresolved, seeded rows do not count", () => {
    // A conversation whose `messages` already holds a preview/system row must
    // still show skeletons; only messagesLoaded decides.
    expect(initialThreadState({ messagesLoaded: false })).toBe("loading");
    expect(initialThreadState({})).toBe("loading");
  });

  it("surfaces the first-page error state", () => {
    expect(initialThreadState({ messagesLoaded: false, messagesLoadError: true })).toBe("error");
  });

  it("is ready once the first page resolves, regardless of message count", () => {
    expect(initialThreadState({ messagesLoaded: true })).toBe("ready");
    expect(initialThreadState({ messagesLoaded: true, messagesLoadError: false })).toBe("ready");
  });
});
