import { and, desc, eq, gt, inArray, lt, or, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import {
  chatCalls,
  chatCallSignals,
  chatConversations,
  chatMessages,
  chatParticipants,
  profiles,
  type ChatCallStatus,
} from "@/db/schema";
import type { ApiErrorCode } from "./api/contract";
import { publishChatEvent } from "./chat-events";
import {
  getOrDefaultChatSettings,
  isBlockedBetween,
} from "./chat-server";
import { log } from "./log";
import { notifySafe } from "./notifications";
import { sendPushToUser } from "./push-notifications";
import { emitWalletNotificationEvent } from "./wallet-events";

/**
 * 1:1 E2EE WebRTC audio calls over Fazer chat. The server is a signalling relay and call ledger only:
 * SDP and ICE candidates travel as AES-GCM ciphertext the server cannot read, realtime fan-out rides the
 * same PG LISTEN/NOTIFY bus as chat messages, and every terminal transition drops a system message into
 * the thread so the call is visible in history.
 */

/** Ringing unanswered longer than this marks the call missed. */
export const RING_TIMEOUT_MS = 45_000;
/** The callee may still pick up only within this same hard ring window. */
export const ACCEPT_WINDOW_MS = 45_000;
/** An accepted call open this long is force-ended by the sweeper. */
export const MAX_CALL_DURATION_MS = 5 * 60 * 1000;
/** Client-visible warning threshold before the hard duration cutoff. */
export const CALL_WARNING_REMAINING_MS = 30_000;
/** Signal rows live at most this long; signals of terminal calls go immediately. */
export const SIGNAL_RETENTION_MS = 15 * 60 * 1000;

const LIVE_STATUSES: ChatCallStatus[] = ["ringing", "accepted"];
const SIGNAL_MAX_CIPHERTEXT = 48_000;
const SIGNAL_MAX_IV = 64;

export type CallRow = typeof chatCalls.$inferSelect;

export interface CallError {
  ok: false;
  status: number;
  code: ApiErrorCode;
  message: string;
}

export type CallResult<T> = { ok: true; value: T } | CallError;

const fail = <T>(status: number, code: ApiErrorCode, message: string): CallResult<T> => ({
  ok: false,
  status,
  code,
  message,
});

export function callDurationSec(call: CallRow): number | null {
  // Prefer the verified media connect time; answeredAt is the fallback for older rows.
  const startedAt = call.connectedAt ?? call.answeredAt;
  if (!startedAt || !call.endedAt) return null;
  return Math.max(0, Math.round((call.endedAt.getTime() - startedAt.getTime()) / 1000));
}

/** The call info attached to a call system message and to `call:*` realtime payloads. */
export function callInfo(call: CallRow) {
  return {
    id: call.id,
    status: call.status,
    callerId: call.callerId,
    calleeId: call.calleeId,
    durationSec: callDurationSec(call),
    endReason: call.endReason,
    createdAt: call.createdAt.toISOString(),
  };
}

function isParticipantOf(call: CallRow, userId: string): boolean {
  return call.callerId === userId || call.calleeId === userId;
}

async function callerDisplay(db: Database, userId: string) {
  const [profile] = await db
    .select({ username: profiles.username, avatarUrl: profiles.avatarUrl })
    .from(profiles)
    .where(eq(profiles.userId, userId))
    .limit(1);
  return {
    name: profile?.username ? `@${profile.username.replace(/^@+/, "")}` : "Fazer user",
    username: profile?.username ?? null,
    avatarUrl: profile?.avatarUrl ?? null,
  };
}

/** High-priority OS push for an incoming call; best-effort so signalling never depends on a push provider. */
async function pushIncomingCall(db: Database, call: CallRow): Promise<void> {
  try {
    const caller = await callerDisplay(db, call.callerId);
    await sendPushToUser(
      db,
      call.calleeId,
      {
        kind: "call",
        title: caller.name,
        body: "Incoming encrypted voice call…",
        url: `/chat?conversation=${call.conversationId}`,
        tag: `call-${call.id}`,
        icon: caller.avatarUrl ?? "/apple-icon.png",
        badge: "/icon.svg",
        requireInteraction: false,
        renotify: true,
        actions: [
          { action: "accept", title: "Accept" },
          { action: "decline", title: "Decline" },
        ],
        callId: call.id,
        conversationId: call.conversationId,
        createdAt: call.createdAt.toISOString(),
        category: "call",
        callerHandle: caller.username ? `@${caller.username.replace(/^@+/, "")}` : null,
      },
      { urgency: "high", ttlSeconds: 45, topic: `call-${call.id}` },
    );
  } catch (error) {
    log.warn("incoming call push failed", { callId: call.id, error: error instanceof Error ? error.message : String(error) });
  }
}

/** Replaces a ringing OS notification with a missed-call card or closes it after a normal terminal state. */
async function pushCallEnded(db: Database, call: CallRow): Promise<void> {
  try {
    const replaceAsMissed = call.status === "missed" || call.status === "cancelled";
    const caller = replaceAsMissed ? await callerDisplay(db, call.callerId) : null;
    await sendPushToUser(
      db,
      call.calleeId,
      {
        kind: "call-ended",
        callStatus: call.status,
        title: replaceAsMissed ? "Missed voice call" : "Call ended",
        body: replaceAsMissed ? `Missed voice call from ${caller?.name ?? "Fazer user"}` : "The call has ended.",
        url: `/chat?conversation=${call.conversationId}`,
        tag: `call-${call.id}`,
        icon: caller?.avatarUrl ?? "/apple-icon.png",
        badge: "/icon.svg",
        callId: call.id,
        conversationId: call.conversationId,
        createdAt: (call.endedAt ?? call.createdAt).toISOString(),
        category: "call",
      },
      { urgency: "high", ttlSeconds: 300, topic: `call-${call.id}` },
    );
  } catch (error) {
    log.warn("call ended push failed", { callId: call.id, error: error instanceof Error ? error.message : String(error) });
  }
}

/**
 * Everything a terminal transition leaves behind: a system message in the thread carrying the call id,
 * a bumped lastMessageAt, a `message:new` event so open threads update live, a `call:ended` event, and
 * for a missed call a notification for the callee. Idempotent per call: if a system message with this
 * callId already exists, nothing is inserted or published twice.
 */
async function recordCallEnd(db: Database, call: CallRow, now: Date): Promise<void> {
  const targets = [call.callerId, call.calleeId];
  // The peer's hangup banner matters more than history: publish call:ended BEFORE the
  // slower DB side effects (system message insert, notification) so it lands fast.
  await publishChatEvent(db, targets, {
    type: "call:ended",
    conversationId: call.conversationId,
    data: { call: callInfo(call) },
  });

  const messageDto = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: chatMessages.id })
      .from(chatMessages)
      .where(and(eq(chatMessages.callId, call.id), eq(chatMessages.kind, "system")))
      .limit(1);
    if (existing) return null;

    const [inserted] = await tx
      .insert(chatMessages)
      .values({
        conversationId: call.conversationId,
        senderId: call.callerId,
        kind: "system",
        callId: call.id,
        ciphertext: null,
        iv: null,
        createdAt: now,
      })
      .returning();
    await tx
      .update(chatConversations)
      .set({ lastMessageAt: now, updatedAt: now })
      .where(eq(chatConversations.id, call.conversationId));

    return {
      id: inserted.id,
      conversationId: inserted.conversationId,
      senderId: inserted.senderId,
      kind: inserted.kind,
      ciphertext: null,
      iv: null,
      senderKeyVersion: inserted.senderKeyVersion,
      recipientKeyVersion: inserted.recipientKeyVersion,
      clientId: null,
      replyToId: null,
      isPinned: false,
      isBookmarked: false,
      deliveredAt: null,
      readAt: null,
      editedAt: null,
      deletedAt: null,
      expiresAt: null,
      createdAt: inserted.createdAt.toISOString(),
      payment: null,
      call: callInfo(call),
    };
  });

  if (messageDto) {
    await publishChatEvent(db, targets, {
      type: "message:new",
      conversationId: call.conversationId,
      messageId: messageDto.id,
      userId: call.callerId,
      data: { message: messageDto },
    });
  }

  if (call.status === "missed") {
    const caller = await callerDisplay(db, call.callerId);
    await notifySafe(db, {
      userId: call.calleeId,
      type: "system",
      title: "Missed call",
      body: `Missed a voice call from ${caller.name}.`,
      dedupeKey: `call:missed:${call.id}`,
      metadata: {
        category: "call",
        actionUrl: `/chat?conversation=${call.conversationId}`,
        actionLabel: "Call Back",
        conversationId: call.conversationId,
        sender: {
          userId: call.callerId,
          name: caller.name,
          username: caller.username ?? undefined,
          avatarUrl: caller.avatarUrl,
        },
        status: "Missed call",
      },
      skipPush: true,
    });
  }

  // The OS-level ringing prompt must not survive a terminal call; this replaces or closes it.
  await pushCallEnded(db, call);
  emitWalletNotificationEvent(call.calleeId, { unreadCount: 0, notificationId: call.id });
}

/** Returns the updated row when this call actually transitioned, null when another writer beat us to it. */
async function transitionToTerminal(
  db: Database,
  call: CallRow,
  status: ChatCallStatus,
  opts: { endedBy?: string | null; endReason?: string | null; now?: Date } = {},
): Promise<CallRow | null> {
  const now = opts.now ?? new Date();
  const [updated] = await db
    .update(chatCalls)
    .set({ status, endedAt: now, endedBy: opts.endedBy ?? null, endReason: opts.endReason ?? null })
    .where(and(eq(chatCalls.id, call.id), inArray(chatCalls.status, LIVE_STATUSES)))
    .returning();
  if (!updated) return null;
  await recordCallEnd(db, updated, now);
  return updated;
}

export type StartCallResult = CallResult<CallRow>;

/**
 * Starts a call: both participants' ids are advisory-locked in sorted order so two simultaneous dials
 * between the same pair (or a second call for a busy user) race over the lock, never over the data.
 */
export async function startCall(
  db: Database,
  p: {
    userId: string;
    conversationId: string;
    callerKeyVersion: number;
    calleeKeyVersion: number;
    now?: Date;
  },
): Promise<StartCallResult> {
  const now = p.now ?? new Date();
  // One round trip for participation AND the peer: both users live on chat_participants.
  const participantRows = await db
    .select({ userId: chatParticipants.userId })
    .from(chatParticipants)
    .where(eq(chatParticipants.conversationId, p.conversationId));
  if (!participantRows.some((r) => r.userId === p.userId)) {
    return fail(403, "UNAUTHORIZED", "Not a participant of this conversation");
  }
  const calleeId = participantRows.find((r) => r.userId !== p.userId)?.userId;
  if (!calleeId) return fail(404, "NOT_FOUND", "Conversation peer not found");

  // Everything independent of the transaction resolves in one round trip batch;
  // the stale-call sweep still finishes before the advisory-lock transaction begins.
  const [blocked, calleeSettings, callerProfile] = await Promise.all([
    isBlockedBetween(db, p.userId, calleeId),
    getOrDefaultChatSettings(db, calleeId),
    db
      .select({ username: profiles.username, displayName: profiles.displayName, avatarUrl: profiles.avatarUrl })
      .from(profiles)
      .where(eq(profiles.userId, p.userId))
      .limit(1)
      .then((rows) => rows[0]),
    expireStaleCalls(db, now),
  ]);
  if (blocked) {
    return fail(403, "BLOCKED", "Calls are blocked between you and this user");
  }
  if (!calleeSettings.receiveAudioCalls) {
    return fail(403, "CALLS_DISABLED", "This user does not accept audio calls");
  }
  if (
    calleeSettings.allowedCallersOnly &&
    !(callerProfile?.username && calleeSettings.allowedCallerHandles.includes(`@${callerProfile.username.toLowerCase()}`))
  ) {
    return fail(403, "CALLS_DISABLED", "This user only accepts calls from their allowed list");
  }

  const started = await db.transaction(async (tx) => {
    // Both participants' ids are advisory-locked in sorted order so two simultaneous dials
    // between the same pair (or a second call for a busy user) race over the lock, never
    // over the data, taken in one statement.
    const [a, b] = [p.userId, calleeId].sort();
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${a})), pg_advisory_xact_lock(hashtext(${b}))`);
    const [busy] = await tx
      .select({ id: chatCalls.id })
      .from(chatCalls)
      .where(
        and(
          inArray(chatCalls.status, LIVE_STATUSES),
          or(
            inArray(chatCalls.callerId, [p.userId, calleeId]),
            inArray(chatCalls.calleeId, [p.userId, calleeId]),
          ),
        ),
      )
      .limit(1);
    if (busy) return { busy: true as const };

    const [inserted] = await tx
      .insert(chatCalls)
      .values({
        conversationId: p.conversationId,
        callerId: p.userId,
        calleeId,
        status: "ringing",
        callerKeyVersion: p.callerKeyVersion,
        calleeKeyVersion: p.calleeKeyVersion,
        createdAt: now,
      })
      .returning();
    return { call: inserted };
  });
  if ("busy" in started) return fail(409, "BUSY", "A call is already ringing or in progress");

  const row = started.call;
  await publishChatEvent(db, [row.callerId, row.calleeId], {
    type: "call:ringing",
    conversationId: row.conversationId,
    // The full DTO rides the event so the callee's client needs no follow-up fetch to ring.
    data: {
      call: {
        ...callInfo(row),
        conversationId: row.conversationId,
        callerKeyVersion: row.callerKeyVersion,
        calleeKeyVersion: row.calleeKeyVersion,
        createdAt: row.createdAt.toISOString(),
      },
    },
  });
  // Honour the callee's call notification setting for the OS push; SSE signalling is unaffected.
  if (calleeSettings.callNotifications !== false) {
    await pushIncomingCall(db, row);
  }
  emitWalletNotificationEvent(row.calleeId, {
    unreadCount: 1,
    notificationId: row.id,
    createdAt: row.createdAt.toISOString(),
    category: "call",
  });
  return { ok: true, value: row };
}

/** The callee picks up. After ACCEPT_WINDOW_MS the call is already on its way to "missed". */
export async function acceptCall(
  db: Database,
  p: { userId: string; callId: string; now?: Date; defer?: (work: () => Promise<void>) => void },
): Promise<CallResult<CallRow>> {
  const now = p.now ?? new Date();
  const [call] = await db.select().from(chatCalls).where(eq(chatCalls.id, p.callId)).limit(1);
  if (!call) return fail(404, "NOT_FOUND", "Call not found");
  if (call.calleeId !== p.userId) return fail(403, "UNAUTHORIZED", "Only the callee can accept this call");
  if (call.status === "accepted") {
    await publishChatEvent(db, [call.callerId, call.calleeId], {
      type: "call:accepted",
      conversationId: call.conversationId,
      data: { call: callInfo(call), renegotiate: true },
    });
    emitWalletNotificationEvent(call.calleeId, { unreadCount: 0, notificationId: call.id });
    return { ok: true, value: call };
  }
  if (call.status !== "ringing") return fail(409, "CONFLICT", "This call has already ended");

  if (now.getTime() - call.createdAt.getTime() > ACCEPT_WINDOW_MS) {
    const missed = await transitionToTerminal(db, call, "missed", { endReason: "timeout", now });
    return fail(409, "CONFLICT", `Call timed out (status: ${missed?.status ?? "missed"})`);
  }

  const [accepted] = await db
    .update(chatCalls)
    .set({ status: "accepted", answeredAt: now })
    .where(and(eq(chatCalls.id, call.id), eq(chatCalls.status, "ringing")))
    .returning();
  let row = accepted;
  if (!row) {
    // The status can change between the first read and this conditional update: the caller may
    // have cancelled, the ring may have timed out, or another callee owner may have won. Never
    // fabricate an accepted row in that race - only a row that is accepted in the database may
    // continue, every terminal state is a hard conflict.
    const [fresh] = await db.select().from(chatCalls).where(eq(chatCalls.id, call.id)).limit(1);
    if (!fresh) return fail(404, "NOT_FOUND", "Call not found");
    if (fresh.status !== "accepted") return fail(409, "CONFLICT", "This call has already ended");
    row = fresh;
  }
  await publishChatEvent(db, [row.callerId, row.calleeId], {
    type: "call:accepted",
    conversationId: row.conversationId,
    data: { call: callInfo(row) },
  });
  emitWalletNotificationEvent(row.calleeId, { unreadCount: 0, notificationId: row.id });
  // Only the winner sends a dismissal. Reconnects must not fan out another push.
  if (accepted) {
    const dismiss = async () => {
      try {
        await sendPushToUser(db, row.calleeId, {
          kind: "call-answered", callId: row.id, callStatus: "accepted", category: "call",
          title: "Call answered", body: "", tag: `call-${row.id}`, createdAt: now.toISOString(),
        }, { urgency: "high", ttlSeconds: 45, topic: `call-${row.id}` });
      } catch {
        log.warn("call answer dismissal failed", { callId: row.id });
      }
    };
    if (p.defer) p.defer(dismiss);
    else await dismiss();
  }
  return { ok: true, value: row };
}

/**
 * The callee's client acknowledges the incoming-call banner is actually on screen, the caller's
 * "Calling…" flips to "Ringing…" on this `call:delivered` event. Idempotent for live calls.
 */
export async function ackRinging(
  db: Database,
  p: { userId: string; callId: string },
): Promise<CallResult<CallRow>> {
  const [call] = await db.select().from(chatCalls).where(eq(chatCalls.id, p.callId)).limit(1);
  if (!call) return fail(404, "NOT_FOUND", "Call not found");
  if (call.calleeId !== p.userId) return fail(403, "UNAUTHORIZED", "Only the callee can acknowledge ringing");
  if (call.status !== "ringing") return { ok: true, value: call };

  await publishChatEvent(db, [call.callerId], {
    type: "call:delivered",
    conversationId: call.conversationId,
    data: { callId: call.id },
  });
  return { ok: true, value: call };
}

/**
 * The first peer whose PeerConnection reaches "connected" stamps connected_at. Conditional
 * first-writer-wins update, later posts return the already-stamped row without republishing.
 * Both clients then run their timers off the same server timestamp.
 */
export async function markCallConnected(
  db: Database,
  p: { userId: string; callId: string; now?: Date },
): Promise<CallResult<CallRow>> {
  const now = p.now ?? new Date();
  const [call] = await db.select().from(chatCalls).where(eq(chatCalls.id, p.callId)).limit(1);
  if (!call) return fail(404, "NOT_FOUND", "Call not found");
  if (!isParticipantOf(call, p.userId)) return fail(403, "UNAUTHORIZED", "Not a participant of this call");
  if (call.connectedAt) return { ok: true, value: call };
  if (call.status !== "accepted") {
    return fail(409, "CONFLICT", `Call is not connected (status: ${call.status})`);
  }

  const [updated] = await db
    .update(chatCalls)
    .set({ connectedAt: now })
    .where(and(eq(chatCalls.id, call.id), eq(chatCalls.status, "accepted"), sql`${chatCalls.connectedAt} is null`))
    .returning();
  if (!updated) {
    const [fresh] = await db.select().from(chatCalls).where(eq(chatCalls.id, p.callId)).limit(1);
    return { ok: true, value: fresh ?? call };
  }

  await publishChatEvent(db, [updated.callerId, updated.calleeId], {
    type: "call:connected",
    conversationId: updated.conversationId,
    data: { callId: updated.id, connectedAt: updated.connectedAt!.toISOString() },
  });
  return { ok: true, value: updated };
}

/** The callee declines a ringing call. */
export async function declineCall(
  db: Database,
  p: { userId: string; callId: string; now?: Date },
): Promise<CallResult<CallRow>> {
  const now = p.now ?? new Date();
  const [call] = await db.select().from(chatCalls).where(eq(chatCalls.id, p.callId)).limit(1);
  if (!call) return fail(404, "NOT_FOUND", "Call not found");
  if (call.calleeId !== p.userId) return fail(403, "UNAUTHORIZED", "Only the callee can decline this call");
  if (call.status !== "ringing") {
    return call.status === "declined" ? { ok: true, value: call } : fail(409, "CONFLICT", "This call has already ended");
  }
  const row = (await transitionToTerminal(db, call, "declined", { endedBy: p.userId, endReason: "declined", now })) ?? {
    ...call,
    status: "declined" as const,
  };
  return { ok: true, value: row };
}

export const CALL_END_REASONS = ["timeout", "hangup", "failed"] as const;
export type CallEndReason = (typeof CALL_END_REASONS)[number];

/** Where a call failed, stored as `failed:<detail>` in end_reason for diagnostics. */
export const CALL_FAILURE_DETAILS = ["mic", "ice_servers", "ice", "signal", "unknown"] as const;
export type CallFailureDetail = (typeof CALL_FAILURE_DETAILS)[number];

/**
 * Either participant ends a call. Caller + ringing is a cancel (or "missed" when the client reports a
 * ring timeout); callee + ringing is a decline; accepted is a normal end. Terminal calls are a no-op.
 */
export async function endCall(
  db: Database,
  p: { userId: string; callId: string; reason?: CallEndReason; detail?: CallFailureDetail; now?: Date },
): Promise<CallResult<CallRow>> {
  const now = p.now ?? new Date();
  const [call] = await db.select().from(chatCalls).where(eq(chatCalls.id, p.callId)).limit(1);
  if (!call) return fail(404, "NOT_FOUND", "Call not found");
  if (!isParticipantOf(call, p.userId)) return fail(403, "UNAUTHORIZED", "Not a participant of this call");
  if (!LIVE_STATUSES.includes(call.status)) return { ok: true, value: call };

  let status: ChatCallStatus;
  if (p.reason === "failed") {
    status = "failed";
  } else if (call.status === "accepted") {
    status = "ended";
  } else if (p.reason === "timeout") {
    status = "missed";
  } else if (call.callerId === p.userId) {
    status = "cancelled";
  } else {
    status = "declined";
  }
  const endReason = p.reason === "failed" && p.detail ? `failed:${p.detail}` : (p.reason ?? null);
  const row = (await transitionToTerminal(db, call, status, {
    endedBy: p.userId,
    endReason,
    now,
  })) ?? { ...call, status };
  return { ok: true, value: row };
}

/**
 * Ringing calls older than RING_TIMEOUT_MS go to "missed"; accepted calls older than
 * MAX_CALL_DURATION_MS go to "ended". Every transition runs the full terminal side-effects.
 */
export async function expireStaleCalls(db: Database, now: Date = new Date()): Promise<number> {
  const stale = await db
    .select()
    .from(chatCalls)
    .where(
      or(
        and(eq(chatCalls.status, "ringing"), lt(chatCalls.createdAt, new Date(now.getTime() - RING_TIMEOUT_MS))),
        and(eq(chatCalls.status, "accepted"), lt(chatCalls.answeredAt, new Date(now.getTime() - MAX_CALL_DURATION_MS))),
      ),
    )
    .limit(50);
  let expired = 0;
  for (const call of stale) {
    const status: ChatCallStatus = call.status === "ringing" ? "missed" : "ended";
    const row = await transitionToTerminal(db, call, status, { endReason: "timeout", now });
    if (row) expired++;
  }
  return expired;
}

/** Deletes signals of terminal calls and any signal older than SIGNAL_RETENTION_MS. */
export async function purgeCallSignals(db: Database, now: Date = new Date()): Promise<number> {
  const deleted = await db
    .delete(chatCallSignals)
    .where(
      or(
        sql`${chatCallSignals.callId} in (select ${chatCalls.id} from ${chatCalls} where ${chatCalls.status} not in ('ringing', 'accepted'))`,
        lt(chatCallSignals.createdAt, new Date(now.getTime() - SIGNAL_RETENTION_MS)),
      ),
    )
    .returning({ id: chatCallSignals.id });
  return deleted.length;
}

export type SignalRow = typeof chatCallSignals.$inferSelect;

/** Stores an encrypted signal for the peer and pings them with a tiny `call:signal` event (no SDP). */
export async function addSignal(
  db: Database,
  p: { userId: string; callId: string; kind: string; ciphertext: string; iv: string },
): Promise<CallResult<SignalRow>> {
  if (p.ciphertext.length > SIGNAL_MAX_CIPHERTEXT || p.iv.length > SIGNAL_MAX_IV) {
    return fail(400, "BAD_REQUEST", "Signal payload is too large");
  }
  const [call] = await db.select().from(chatCalls).where(eq(chatCalls.id, p.callId)).limit(1);
  if (!call) return fail(404, "NOT_FOUND", "Call not found");
  if (!isParticipantOf(call, p.userId)) return fail(403, "UNAUTHORIZED", "Not a participant of this call");
  if (!LIVE_STATUSES.includes(call.status)) return fail(409, "CONFLICT", "This call has already ended");
  if (p.kind === "offer" && p.userId !== call.callerId) {
    return fail(403, "UNAUTHORIZED", "Only the caller sends the offer");
  }

  const toUserId = call.callerId === p.userId ? call.calleeId : call.callerId;
  const [inserted] = await db
    .insert(chatCallSignals)
    .values({
      callId: call.id,
      fromUserId: p.userId,
      toUserId,
      kind: p.kind as SignalRow["kind"],
      ciphertext: p.ciphertext,
      iv: p.iv,
    })
    .returning();

  await publishChatEvent(db, [toUserId], {
    type: "call:signal",
    conversationId: call.conversationId,
    data: { callId: call.id, signalId: inserted.id },
  });
  return { ok: true, value: inserted };
}

/** Signals addressed to this user on this call, after `afterId`, oldest first. */
export async function listSignals(
  db: Database,
  p: { userId: string; callId: string; afterId?: number },
): Promise<CallResult<SignalRow[]>> {
  const [call] = await db.select().from(chatCalls).where(eq(chatCalls.id, p.callId)).limit(1);
  if (!call) return fail(404, "NOT_FOUND", "Call not found");
  if (!isParticipantOf(call, p.userId)) return fail(403, "UNAUTHORIZED", "Not a participant of this call");

  const rows = await db
    .select()
    .from(chatCallSignals)
    .where(
      and(
        eq(chatCallSignals.callId, call.id),
        eq(chatCallSignals.toUserId, p.userId),
        ...(p.afterId ? [gt(chatCallSignals.id, p.afterId)] : []),
      ),
    )
    .orderBy(chatCallSignals.id)
    .limit(200);
  return { ok: true, value: rows };
}

/** The user's single live call (ringing or accepted), newest first, for reload/reconnect. */
export async function getActiveCall(db: Database, userId: string, now: Date = new Date()): Promise<CallRow | null> {
  const [call] = await db
    .select()
    .from(chatCalls)
    .where(
      and(
        or(eq(chatCalls.callerId, userId), eq(chatCalls.calleeId, userId)),
        inArray(chatCalls.status, LIVE_STATUSES),
      ),
    )
    .orderBy(desc(chatCalls.createdAt))
    .limit(1);
  if (!call) return null;
  if (call.status === "ringing" && now.getTime() - call.createdAt.getTime() > RING_TIMEOUT_MS) {
    await transitionToTerminal(db, call, "missed", { endReason: "timeout", now });
    return null;
  }
  if (call.status === "accepted" && now.getTime() - (call.answeredAt ?? call.createdAt).getTime() > MAX_CALL_DURATION_MS) {
    await transitionToTerminal(db, call, "ended", { endReason: "timeout", now });
    return null;
  }
  return call;
}
