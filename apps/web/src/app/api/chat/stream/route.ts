import { eq, inArray } from "drizzle-orm";
import { connection } from "next/server";
import { db } from "@/db/client";
import { chatParticipants, chatSettings } from "@/db/schema";
import {
  markUserOffline,
  markUserOnline,
  publishChatEvent,
  subscribeChatEvents,
  type ChatRealtimeEvent,
} from "@/lib/chat-events";
import { getOrDefaultChatSettings } from "@/lib/chat-server";
import { PRESENCE_ONLINE_REANNOUNCE_MS, presenceConnect, presenceDisconnect } from "@/lib/chat-presence";
import { CHAT_STREAM_HEARTBEAT_MS, CHAT_STREAM_LIFETIME_MS, createBoundedSseStream } from "@/lib/chat-stream";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { limitRequest, rateLimited } from "@/lib/rate-limit";
import { acquireSseSlot } from "@/lib/sse-limits";
import { requireUser } from "@/lib/session";
import { subscribeWalletLockEvents } from "@/lib/wallet-events";

export const maxDuration = 200;

/**
 * GET /api/chat/stream
 * Bounded Server-Sent Events stream backed by PostgreSQL LISTEN/NOTIFY + in-process EventEmitter.
 * Closes gracefully at ~50s before Vercel's hard timeout so EventSource reconnects cleanly
 * without Fluid Compute timeout spikes. Presence writes are debounced per-instance so the
 * rotation reconnect does not rewrite `lastSeenAt` or republish `presence:status` to peers.
 */
export async function GET(request: Request) {
  await connection();
  if (request.signal.aborted) {
    return new Response(null, { status: 204 });
  }
  const user = await requireUser();
  if (user instanceof Response) return user;
  const limited = await limitRequest(`chat-stream:${user.id}`, 30);
  if (limited) return limited;

  // Locked sessions never stream or read private data: the server re-verifies the unlock
  // cookie and force-lock state on every connect, so a locked tab cannot keep leeching balances.
  const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
  if (lockBlock) return lockBlock;
  if (request.signal.aborted) {
    return new Response(null, { status: 204 });
  }

  // Concurrent streams per user (and per instance) are capped separately from the per-minute
  // connect limit: each stream holds a presence subscription and PG LISTEN consumer.
  const streamAbort = new AbortController();
  if (request.signal.aborted) streamAbort.abort();
  else request.signal.addEventListener("abort", () => streamAbort.abort(), { once: true });
  const sseSlot = acquireSseSlot("chat-stream", user.id, {
    onEvict: () => streamAbort.abort(),
  });
  if (!sseSlot) return rateLimited(3);

  const database = db();

  const notifyPeersPresence = async (isOnline: boolean) => {
    try {
      const mySettings = await getOrDefaultChatSettings(database, user.id);
      if (!mySettings.showOnlineStatus) return;

      const myConvs = await database
        .select({ conversationId: chatParticipants.conversationId })
        .from(chatParticipants)
        .where(eq(chatParticipants.userId, user.id));
      if (myConvs.length === 0) return;

      const peerParts = await database
        .select({ userId: chatParticipants.userId })
        .from(chatParticipants)
        .where(inArray(chatParticipants.conversationId, myConvs.map((c) => c.conversationId)));
      const peerIds = [...new Set(peerParts.map((p) => p.userId).filter((id) => id !== user.id))];
      if (peerIds.length === 0) return;

      await publishChatEvent(database, peerIds, {
        type: "presence:status",
        userId: user.id,
        data: { isOnline, lastSeenAt: new Date().toISOString() },
      });
    } catch {
      // Non-fatal presence notification failure
    }
  };

  const stream = createBoundedSseStream({
    signal: streamAbort.signal,
    lifetimeMs: CHAT_STREAM_LIFETIME_MS,
    heartbeatMs: CHAT_STREAM_HEARTBEAT_MS,
    onStart(safeEnqueue) {
      const becameOnline = markUserOnline(user.id);
      if (becameOnline) {
        // Rotation reconnects within the reannounce window skip the DB upsert and the peer
        // fan-out entirely; only a first connect or a genuine return after going offline
        // announces presence.
        const { announce } = presenceConnect(user.id);
        if (announce) {
          void (async () => {
            // Cross-instance dedupe: per-instance presence state is empty when a rotation
            // lands on a cold instance, but a fresh `lastSeenAt` proves another instance
            // already wrote presence inside the reannounce window - the upsert and the peer
            // fan-out would be pure churn. Edge case: a user who genuinely returns within
            // the window of their own offline commit re-announces one rotation later at
            // the latest, because lastSeenAt is never refreshed by skipped writes.
            try {
              const rows = await database
                .select({ lastSeenAt: chatSettings.lastSeenAt })
                .from(chatSettings)
                .where(eq(chatSettings.userId, user.id))
                .limit(1);
              const lastSeenAt = rows[0]?.lastSeenAt;
              if (lastSeenAt && Date.now() - new Date(lastSeenAt).getTime() < PRESENCE_ONLINE_REANNOUNCE_MS) {
                return;
              }
            } catch {
              // Presence is best-effort; fall through to the write path on read failure.
            }
            void database
              .insert(chatSettings)
              .values({ userId: user.id, lastSeenAt: new Date(), updatedAt: new Date() })
              .onConflictDoUpdate({
                target: chatSettings.userId,
                set: { lastSeenAt: new Date(), updatedAt: new Date() },
              })
              .catch(() => {});
            void notifyPeersPresence(true);
          })();
        }
      }

      safeEnqueue(`retry: 3000\nevent: connected\ndata: ${JSON.stringify({ userId: user.id, ts: new Date().toISOString() })}\n\n`);

      const unsubscribe = subscribeChatEvents(user.id, (event: ChatRealtimeEvent) => {
        safeEnqueue(`event: chat\ndata: ${JSON.stringify(event)}\n\n`);
      });

      // App Lock engages mid-stream: abort immediately so no further chat events leak to a
      // locked tab (the reconnect path re-checks requireAppLockReadAccess anyway).
      const unsubscribeLock = subscribeWalletLockEvents(user.id, () => streamAbort.abort());

      return () => {
        sseSlot.release();
        unsubscribeLock();
        unsubscribe();
        const becameOffline = markUserOffline(user.id);
        if (becameOffline) {
          // The offline commit is debounced, never suppressed: a rotation reconnect (~3s)
          // cancels it before it fires, while a genuine departure still commits within the
          // debounce window and always updates `lastSeenAt` plus peer presence.
          presenceDisconnect(user.id, () => {
            void database
              .insert(chatSettings)
              .values({ userId: user.id, lastSeenAt: new Date(), updatedAt: new Date() })
              .onConflictDoUpdate({
                target: chatSettings.userId,
                set: { lastSeenAt: new Date(), updatedAt: new Date() },
              })
              .catch(() => {});
            void notifyPeersPresence(false);
          });
        }
      };
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
