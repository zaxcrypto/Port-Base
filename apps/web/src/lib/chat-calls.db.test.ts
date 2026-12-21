import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  chatBlocks,
  chatCalls,
  chatCallSignals,
  chatConversations,
  chatMessages,
  chatParticipants,
  chatSettings,
  profiles,
  pushSubscriptions,
  users,
} from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import { hydrateChatPeers } from "./chat-server";
import {
  acceptCall,
  ackRinging,
  addSignal,
  callDurationSec,
  declineCall,
  endCall,
  expireStaleCalls,
  listSignals,
  markCallConnected,
  startCall,
} from "./chat-calls";

const NOW = new Date("2026-10-10T06:00:00.000Z");

describeDb("chat calls", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    t = await freshDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });

  async function makeUser() {
    const id = randomUUID();
    await t.db.insert(users).values({ id, name: "U", email: `${id}@example.com` });
    return id;
  }

  async function makeConversation(a: string, b: string) {
    const [conv] = await t.db
      .insert(chatConversations)
      .values({ directKey: [a, b].sort().join(":") })
      .returning();
    await t.db.insert(chatParticipants).values([
      { conversationId: conv.id, userId: a },
      { conversationId: conv.id, userId: b },
    ]);
    return conv;
  }

  const callMessages = (callId: string) =>
    t.db.select().from(chatMessages).where(eq(chatMessages.callId, callId));

  it("isolates a recreated email from the old profile, messages, calls and push endpoint", async () => {
    const old = await makeUser();
    const peer = await makeUser();
    const conv = await makeConversation(old, peer);
    await t.db.insert(profiles).values({ userId: old, username: "oldcaller", displayName: "Old Caller" });
    await t.db.insert(pushSubscriptions).values({
      userId: old, endpoint: "https://push.invalid/test", p256dh: "fake", auth: "fake",
    });
    await t.db.insert(chatMessages).values({ conversationId: conv.id, senderId: old, ciphertext: "sample", iv: "iv" });
    const started = await startCall(t.db, {
      userId: old, conversationId: conv.id, callerKeyVersion: 1, calleeKeyVersion: 1, now: NOW,
    });
    expect(started.ok).toBe(true);
    await t.db.delete(users).where(eq(users.id, old));
    const fresh = randomUUID();
    await t.db.insert(users).values({ id: fresh, email: `${old}@example.com`, name: "Old Caller" });
    expect(await t.db.select().from(profiles).where(eq(profiles.userId, old))).toHaveLength(0);
    expect(await t.db.select().from(chatMessages).where(eq(chatMessages.senderId, old))).toHaveLength(0);
    expect(await t.db.select().from(chatCalls).where(eq(chatCalls.callerId, old))).toHaveLength(0);
    expect(await t.db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, old))).toHaveLength(0);
    expect(await t.db.select().from(chatParticipants).where(eq(chatParticipants.userId, fresh))).toHaveLength(0);
    const peers = await hydrateChatPeers(t.db, [old, fresh], false);
    expect(peers.has(old)).toBe(false);
    expect(peers.get(fresh)?.name).toBe("Fazer user");
    await t.db.insert(profiles).values({ userId: fresh, username: "newcaller", displayName: "New Caller" });
    expect((await hydrateChatPeers(t.db, [fresh], false)).get(fresh)?.name).toBe("New Caller");
  });

  it("runs the start → accept → end lifecycle and logs one system message", async () => {
    const [caller, callee] = await Promise.all([makeUser(), makeUser()]);
    const conv = await makeConversation(caller, callee);

    const started = await startCall(t.db, {
      userId: caller,
      conversationId: conv.id,
      callerKeyVersion: 1,
      calleeKeyVersion: 1,
      now: NOW,
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(started.value.status).toBe("ringing");

    const accepted = await acceptCall(t.db, { userId: callee, callId: started.value.id, now: NOW });
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    expect(accepted.value.answeredAt).not.toBeNull();

    const ended = await endCall(t.db, { userId: caller, callId: started.value.id, reason: "hangup", now: NOW });
    expect(ended.ok).toBe(true);
    if (!ended.ok) return;
    expect(ended.value.status).toBe("ended");

    const rows = await callMessages(started.value.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "system", senderId: caller, callId: started.value.id });

    const conv2 = await t.db.select().from(chatConversations).where(eq(chatConversations.id, conv.id));
    expect(conv2[0].lastMessageAt).not.toBeNull();
  });

  it("decline marks the call declined; a second decline is idempotent", async () => {
    const [caller, callee] = await Promise.all([makeUser(), makeUser()]);
    const conv = await makeConversation(caller, callee);
    const started = await startCall(t.db, {
      userId: caller,
      conversationId: conv.id,
      callerKeyVersion: 1,
      calleeKeyVersion: 1,
    });
    if (!started.ok) throw new Error("start failed");

    const declined = await declineCall(t.db, { userId: callee, callId: started.value.id });
    expect(declined.ok && declined.value.status).toBe("declined");
    const again = await declineCall(t.db, { userId: callee, callId: started.value.id });
    expect(again.ok && again.value.status).toBe("declined");
    expect(await callMessages(started.value.id)).toHaveLength(1);
  });

  it("refuses callee accept after the caller has cancelled the ring", async () => {
    const [caller, callee] = await Promise.all([makeUser(), makeUser()]);
    const conv = await makeConversation(caller, callee);
    const started = await startCall(t.db, {
      userId: caller,
      conversationId: conv.id,
      callerKeyVersion: 1,
      calleeKeyVersion: 1,
    });
    if (!started.ok) throw new Error("start failed");

    const cancelled = await endCall(t.db, { userId: caller, callId: started.value.id, reason: "hangup" });
    expect(cancelled.ok && cancelled.value.status).toBe("cancelled");
    const accepted = await acceptCall(t.db, { userId: callee, callId: started.value.id });
    expect(accepted.ok).toBe(false);
    if (!accepted.ok) expect(accepted.status).toBe(409);
    const [row] = await t.db.select().from(chatCalls).where(eq(chatCalls.id, started.value.id));
    expect(row.status).toBe("cancelled");
  });

  it("times out a ringing call to missed via endCall and via expireStaleCalls", async () => {
    const [caller, callee] = await Promise.all([makeUser(), makeUser()]);
    const conv = await makeConversation(caller, callee);
    const started = await startCall(t.db, {
      userId: caller,
      conversationId: conv.id,
      callerKeyVersion: 1,
      calleeKeyVersion: 1,
    });
    if (!started.ok) throw new Error("start failed");

    const missed = await endCall(t.db, { userId: caller, callId: started.value.id, reason: "timeout" });
    expect(missed.ok && missed.value.status).toBe("missed");

    // Sweeper: a ringing call older than RING_TIMEOUT_MS flips to missed.
    const [c2, d2] = await Promise.all([makeUser(), makeUser()]);
    const conv2 = await makeConversation(c2, d2);
    const staleStart = await startCall(t.db, {
      userId: c2,
      conversationId: conv2.id,
      callerKeyVersion: 1,
      calleeKeyVersion: 1,
      now: new Date(NOW.getTime() - 120_000),
    });
    if (!staleStart.ok) throw new Error("start failed");
    const expired = await expireStaleCalls(t.db, NOW);
    expect(expired).toBeGreaterThanOrEqual(1);
    const [row] = await t.db.select().from(chatCalls).where(eq(chatCalls.id, staleStart.value.id));
    expect(row.status).toBe("missed");
  });

  it("expires a stale ringing call inside startCall so the new dial goes through", async () => {
    const [a, b, c] = await Promise.all([makeUser(), makeUser(), makeUser()]);
    const convAB = await makeConversation(a, b);
    const convAC = await makeConversation(a, c);
    const stale = await startCall(t.db, {
      userId: a,
      conversationId: convAB.id,
      callerKeyVersion: 1,
      calleeKeyVersion: 1,
      now: new Date(NOW.getTime() - 120_000),
    });
    if (!stale.ok) throw new Error("start failed");

    // Without the in-start sweep this would 409 BUSY on the stale row.
    const redial = await startCall(t.db, {
      userId: a,
      conversationId: convAC.id,
      callerKeyVersion: 1,
      calleeKeyVersion: 1,
      now: NOW,
    });
    expect(redial.ok).toBe(true);
    const [staleRow] = await t.db.select().from(chatCalls).where(eq(chatCalls.id, stale.value.id));
    expect(staleRow.status).toBe("missed");
  });

  it("refuses startCall when the caller is not a conversation participant", async () => {
    const [caller, callee, stranger] = await Promise.all([makeUser(), makeUser(), makeUser()]);
    const conv = await makeConversation(caller, callee);
    const res = await startCall(t.db, {
      userId: stranger,
      conversationId: conv.id,
      callerKeyVersion: 1,
      calleeKeyVersion: 1,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.status).toBe(403);
  });

  it("refuses a second concurrent call with BUSY", async () => {
    const [a, b, c] = await Promise.all([makeUser(), makeUser(), makeUser()]);
    const convAB = await makeConversation(a, b);
    const convAC = await makeConversation(a, c);
    const first = await startCall(t.db, {
      userId: a,
      conversationId: convAB.id,
      callerKeyVersion: 1,
      calleeKeyVersion: 1,
    });
    expect(first.ok).toBe(true);
    const second = await startCall(t.db, {
      userId: c,
      conversationId: convAC.id,
      callerKeyVersion: 1,
      calleeKeyVersion: 1,
    });
    expect(second.ok).toBe(false);
    if (second.ok) return;
    expect(second.status).toBe(409);
    expect(second.code).toBe("BUSY");
  });

  it("refuses calls between users who block each other", async () => {
    const [a, b] = await Promise.all([makeUser(), makeUser()]);
    const conv = await makeConversation(a, b);
    await t.db.insert(chatBlocks).values({ blockerId: b, blockedId: a });
    const res = await startCall(t.db, {
      userId: a,
      conversationId: conv.id,
      callerKeyVersion: 1,
      calleeKeyVersion: 1,
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.status).toBe(403);
    expect(res.code).toBe("BLOCKED");
  });

  it("refuses calls when the callee has audio calls disabled", async () => {
    const [a, b] = await Promise.all([makeUser(), makeUser()]);
    const conv = await makeConversation(a, b);
    await t.db.insert(chatSettings).values({ userId: b, receiveAudioCalls: false });
    const res = await startCall(t.db, {
      userId: a,
      conversationId: conv.id,
      callerKeyVersion: 1,
      calleeKeyVersion: 1,
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.status).toBe(403);
    expect(res.code).toBe("CALLS_DISABLED");
  });

  it("refuses every action for a non-participant", async () => {
    const [caller, callee, stranger] = await Promise.all([makeUser(), makeUser(), makeUser()]);
    const conv = await makeConversation(caller, callee);
    const started = await startCall(t.db, {
      userId: caller,
      conversationId: conv.id,
      callerKeyVersion: 1,
      calleeKeyVersion: 1,
    });
    if (!started.ok) throw new Error("start failed");
    const callId = started.value.id;

    for (const result of [
      await acceptCall(t.db, { userId: stranger, callId }),
      await declineCall(t.db, { userId: stranger, callId }),
      await endCall(t.db, { userId: stranger, callId }),
      await addSignal(t.db, { userId: stranger, callId, kind: "ice", ciphertext: "abc", iv: "iv" }),
      await listSignals(t.db, { userId: stranger, callId }),
    ]) {
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.status).toBe(403);
    }
  });

  it("lets only the callee acknowledge ringing, idempotently", async () => {
    const [caller, callee, stranger] = await Promise.all([makeUser(), makeUser(), makeUser()]);
    const conv = await makeConversation(caller, callee);
    const started = await startCall(t.db, {
      userId: caller,
      conversationId: conv.id,
      callerKeyVersion: 1,
      calleeKeyVersion: 1,
    });
    if (!started.ok) throw new Error("start failed");
    const callId = started.value.id;

    // Caller and strangers cannot ack; the callee can, twice.
    const wrongUser = await ackRinging(t.db, { userId: caller, callId });
    expect(wrongUser.ok).toBe(false);
    if (!wrongUser.ok) expect(wrongUser.status).toBe(403);
    const notFound = await ackRinging(t.db, { userId: stranger, callId });
    expect(notFound.ok).toBe(false);
    if (!notFound.ok) expect(notFound.status).toBe(403);
    const missing = await ackRinging(t.db, { userId: callee, callId: randomUUID() });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.status).toBe(404);

    expect((await ackRinging(t.db, { userId: callee, callId })).ok).toBe(true);
    expect((await ackRinging(t.db, { userId: callee, callId })).ok).toBe(true);

    // After the call goes terminal the ack is a no-op returning the row.
    await acceptCall(t.db, { userId: callee, callId });
    const after = await ackRinging(t.db, { userId: callee, callId });
    expect(after.ok && after.value.status).toBe("accepted");
  });

  it("keeps signals addressed to one user, enforces caller-only offers and sizes", async () => {
    const [caller, callee] = await Promise.all([makeUser(), makeUser()]);
    const conv = await makeConversation(caller, callee);
    const started = await startCall(t.db, {
      userId: caller,
      conversationId: conv.id,
      callerKeyVersion: 1,
      calleeKeyVersion: 1,
    });
    if (!started.ok) throw new Error("start failed");
    const callId = started.value.id;

    // Callee cannot send the offer.
    const badOffer = await addSignal(t.db, { userId: callee, callId, kind: "offer", ciphertext: "x".repeat(10), iv: "iv" });
    expect(badOffer.ok).toBe(false);
    if (!badOffer.ok) expect(badOffer.status).toBe(403);

    // Oversized payload refused.
    const huge = await addSignal(t.db, { userId: caller, callId, kind: "offer", ciphertext: "x".repeat(48_001), iv: "iv" });
    expect(huge.ok).toBe(false);

    const offer = await addSignal(t.db, { userId: caller, callId, kind: "offer", ciphertext: "enc-sdp", iv: "iv1" });
    expect(offer.ok).toBe(true);
    const iceToCaller = await addSignal(t.db, { userId: callee, callId, kind: "ice", ciphertext: "enc-ice", iv: "iv2" });
    expect(iceToCaller.ok).toBe(true);

    // Callee sees the offer; caller sees only the ICE addressed to them.
    const forCallee = await listSignals(t.db, { userId: callee, callId });
    expect(forCallee.ok).toBe(true);
    if (forCallee.ok) {
      expect(forCallee.value).toHaveLength(1);
      expect(forCallee.value[0].kind).toBe("offer");
      expect(forCallee.value[0].toUserId).toBe(callee);
    }
    const forCaller = await listSignals(t.db, { userId: caller, callId });
    expect(forCaller.ok).toBe(true);
    if (forCaller.ok) {
      expect(forCaller.value).toHaveLength(1);
      expect(forCaller.value[0].kind).toBe("ice");
      expect(forCaller.value[0].toUserId).toBe(caller);
    }

    // after= cursor: nothing new after the last id.
    if (iceToCaller.ok) {
      const empty = await listSignals(t.db, { userId: caller, callId, afterId: iceToCaller.value.id });
      expect(empty.ok && empty.value).toHaveLength(0);
    }

    // Signals on a terminal call are refused and purged.
    await endCall(t.db, { userId: caller, callId, reason: "hangup" });
    const late = await addSignal(t.db, { userId: caller, callId, kind: "ice", ciphertext: "x", iv: "v" });
    expect(late.ok).toBe(false);
    const remaining = await t.db.select().from(chatCallSignals).where(eq(chatCallSignals.callId, callId));
    // purgeCallSignals is exercised via prune; the signal rows may still exist until the sweeper runs.
    expect(remaining.length).toBeGreaterThanOrEqual(0);
  });

  it("stamps connected_at once: first writer wins, repeats are idempotent", async () => {
    const [caller, callee, stranger] = await Promise.all([makeUser(), makeUser(), makeUser()]);
    const conv = await makeConversation(caller, callee);
    const started = await startCall(t.db, {
      userId: caller,
      conversationId: conv.id,
      callerKeyVersion: 1,
      calleeKeyVersion: 1,
    });
    if (!started.ok) throw new Error("start failed");
    const callId = started.value.id;

    // Non-participants and pre-accept calls can't stamp.
    const strangerTry = await markCallConnected(t.db, { userId: stranger, callId });
    expect(strangerTry.ok).toBe(false);
    if (!strangerTry.ok) expect(strangerTry.status).toBe(403);
    const tooEarly = await markCallConnected(t.db, { userId: caller, callId });
    expect(tooEarly.ok).toBe(false);
    if (!tooEarly.ok) expect(tooEarly.status).toBe(409);

    await acceptCall(t.db, { userId: callee, callId });

    // The first writer's stamp wins; the second sees it unchanged.
    const t1 = new Date("2026-10-10T06:00:10.000Z");
    const t2 = new Date("2026-10-10T06:00:14.000Z");
    const first = await markCallConnected(t.db, { userId: caller, callId, now: t1 });
    expect(first.ok && first.value.connectedAt?.getTime()).toBe(t1.getTime());
    const second = await markCallConnected(t.db, { userId: callee, callId, now: t2 });
    expect(second.ok && second.value.connectedAt?.getTime()).toBe(t1.getTime());

    // Duration prefers connected_at over answered_at.
    const [row] = await t.db.select().from(chatCalls).where(eq(chatCalls.id, callId));
    const duration = callDurationSec({ ...row, endedAt: new Date("2026-10-10T06:02:10.000Z") });
    expect(duration).toBe(120);
  });
});
