import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hashLockPin } from "./chat-server";

const read = (rel: string) => readFileSync(join(__dirname, rel), "utf8");

const CONV_ID = "550e8400-e29b-41d4-a716-446655440000";

function statePatch(body: unknown) {
  return new Request(`https://fazer.pro/api/chat/conversations/${CONV_ID}/state`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }) as never;
}

async function loadStateRoute(opts: { locked: boolean; pinHash: string | null }) {
  const updates: Array<Record<string, unknown>> = [];
  const database = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => (opts.pinHash ? [{ chatLockPinHash: opts.pinHash }] : []),
        }),
      }),
    }),
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: async () => {
          updates.push(values);
        },
      }),
    }),
  };
  vi.resetModules();
  vi.doMock("next/server", () => ({ connection: async () => {} }));
  vi.doMock("@/db/client", () => ({ db: () => database, ensureDbWarm: async () => true }));
  vi.doMock("@/lib/session", () => ({ requireUser: async () => ({ id: "user-1" }) }));
  vi.doMock("@/lib/rate-limit", () => ({ limitRequest: async () => null }));
  vi.doMock("@/lib/chat-events", () => ({ publishChatEvent: async () => {}, isUserOnline: () => false }));
  vi.doMock("@/lib/chat-server", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/chat-server")>()),
    getConversationParticipants: async () => [
      { userId: "user-1", conversationId: CONV_ID, isLocked: opts.locked },
      { userId: "peer-1", conversationId: CONV_ID, isLocked: false },
    ],
    getOrDefaultChatSettings: async () => ({ hasLockPin: Boolean(opts.pinHash) }),
  }));
  const route = await import("../app/api/chat/conversations/[id]/state/route");
  return { route, updates };
}

describe("Chat Lock server-side unlock gate", () => {
  afterEach(() => {
    vi.doUnmock("next/server");
    vi.doUnmock("@/db/client");
    vi.doUnmock("@/lib/session");
    vi.doUnmock("@/lib/rate-limit");
    vi.doUnmock("@/lib/chat-events");
    vi.doUnmock("@/lib/chat-server");
    vi.resetModules();
  });

  it("rejects unlocking a locked conversation without the PIN", async () => {
    const { route, updates } = await loadStateRoute({ locked: true, pinHash: hashLockPin("424242") });
    const res = await route.PATCH(statePatch({ isLocked: false }), { params: Promise.resolve({ id: CONV_ID }) });
    expect(res.status).toBe(403);
    expect(updates).toHaveLength(0);
  });

  it("rejects unlocking with the wrong PIN", async () => {
    const { route, updates } = await loadStateRoute({ locked: true, pinHash: hashLockPin("424242") });
    const res = await route.PATCH(statePatch({ isLocked: false, lockPin: "000000" }), { params: Promise.resolve({ id: CONV_ID }) });
    expect(res.status).toBe(403);
    expect(updates).toHaveLength(0);
  });

  it("unlocks with the correct PIN", async () => {
    const { route, updates } = await loadStateRoute({ locked: true, pinHash: hashLockPin("424242") });
    const res = await route.PATCH(statePatch({ isLocked: false, lockPin: "424242" }), { params: Promise.resolve({ id: CONV_ID }) });
    expect(res.status).toBe(200);
    expect(updates.some((u) => u.isLocked === false)).toBe(true);
  });

  it("locking a conversation never requires the PIN", async () => {
    const { route, updates } = await loadStateRoute({ locked: false, pinHash: hashLockPin("424242") });
    const res = await route.PATCH(statePatch({ isLocked: true }), { params: Promise.resolve({ id: CONV_ID }) });
    expect(res.status).toBe(200);
    expect(updates.some((u) => u.isLocked === true)).toBe(true);
  });

  it("rejects deleting a locked conversation without the PIN (unlock-bypass shape)", async () => {
    const { route, updates } = await loadStateRoute({ locked: true, pinHash: hashLockPin("424242") });
    const res = await route.PATCH(statePatch({ action: "delete" }), { params: Promise.resolve({ id: CONV_ID }) });
    expect(res.status).toBe(403);
    expect(updates).toHaveLength(0);
  });

  it("deletes an unlocked conversation without any PIN", async () => {
    const { route, updates } = await loadStateRoute({ locked: false, pinHash: hashLockPin("424242") });
    const res = await route.PATCH(statePatch({ action: "delete" }), { params: Promise.resolve({ id: CONV_ID }) });
    expect(res.status).toBe(200);
    expect(updates.length).toBeGreaterThan(0);
  });

  it("unlocking an already-unlocked conversation needs no PIN even when one is set", async () => {
    const { route } = await loadStateRoute({ locked: false, pinHash: hashLockPin("424242") });
    const res = await route.PATCH(statePatch({ isLocked: false }), { params: Promise.resolve({ id: CONV_ID }) });
    expect(res.status).toBe(200);
  });
});

describe("chat payment cards bind to the conversation", () => {
  it("write-time: the transfer must pay exactly this peer in this network mode", () => {
    const route = read("../app/api/chat/conversations/[id]/messages/route.ts");
    expect(route).toContain("eq(fazerTransfers.recipientUserId, peerId)");
    expect(route).toContain("eq(fazerTransfers.networkMode, networkMode)");
    expect(route).toContain("eq(fazerTransfers.senderUserId, user.id)");
  });

  it("render-time: legacy cards only render when the transfer sits inside the participant pair", () => {
    const route = read("../app/api/chat/conversations/[id]/messages/route.ts");
    expect(route).toContain("rawTr.senderUserId === m.senderId");
    expect(route).toContain("rawTr.recipientUserId === otherParty");
    expect(route).toContain("senderUserId: fazerTransfers.senderUserId");
    expect(route).toContain("recipientUserId: fazerTransfers.recipientUserId");
  });
});
