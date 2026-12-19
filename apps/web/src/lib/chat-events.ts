import { EventEmitter } from "node:events";
import { sql } from "drizzle-orm";
import { type Database } from "@/db/client";
import { log } from "./log";
import { listenOnSharedPgConnection } from "./pg-listen";

/**
 * Multi-instance real-time pub/sub bus for Fazer E2EE Chat.
 *
 * Uses a single shared PostgreSQL `LISTEN fazer_chat_events` connection per server instance,
 * multiplexed in memory via an `EventEmitter` keyed by `userId`.
 * - Same-instance delivery: <1ms (in-process emit + deduplicated against PG echo via instanceId).
 * - Multi-instance delivery (horizontally scaled Railway/Node): ~15-40ms via `pg_notify`.
 * - Zero extra infrastructure cost (no Redis/Pusher/Ably required).
 */

export interface ChatRealtimeEvent {
  type:
    | "message:new"
    | "message:sync"
    | "message:edit"
    | "message:delete"
    | "message:pin"
    | "receipt:delivered"
    | "receipt:read"
    | "presence:typing"
    | "presence:status"
    | "conversation:update"
    | "conversation:state"
    | "settings:updated"
    | "profile:updated"
    | "block:updated"
    | "keys:published"
    | "keys:rotated"
    | "call:ringing"
    | "call:accepted"
    | "call:ended"
    | "call:signal"
    | "call:delivered"
    | "call:connected";
  conversationId?: string;
  messageId?: string;
  userId?: string;
  data?: Record<string, unknown>;
  ts?: string;
}

interface PgNotifyEnvelope {
  origin: string;
  targets: string[];
  event: ChatRealtimeEvent;
}

const CHANNEL = "fazer_chat_events";
const MAX_NOTIFY_BYTES = 6_500;

interface ChatBusState {
  instanceId: string;
  emitter: EventEmitter;
  onlineCounts: Map<string, number>;
  listening: boolean;
}

const globalForChatEvents = globalThis as unknown as { __fazerChatBus?: ChatBusState };

function getBus(): ChatBusState {
  if (!globalForChatEvents.__fazerChatBus) {
    const emitter = new EventEmitter();
    emitter.setMaxListeners(0);
    globalForChatEvents.__fazerChatBus = {
      instanceId: `${process.pid}-${Math.random().toString(36).slice(2, 10)}`,
      emitter,
      onlineCounts: new Map(),
      listening: false,
    };
  }
  return globalForChatEvents.__fazerChatBus;
}

function ensurePgListener(): void {
  const bus = getBus();
  if (bus.listening) return;
  bus.listening = true;
  listenOnSharedPgConnection(CHANNEL, (payload) => {
    try {
      const envelope = JSON.parse(payload) as PgNotifyEnvelope;
      if (envelope.origin === bus.instanceId) return; // Already dispatched locally
      for (const uid of envelope.targets) {
        bus.emitter.emit(`chat:${uid}`, envelope.event);
      }
    } catch {
      // Malformed notification payload; ignore safely
    }
  });
}

export function subscribeChatEvents(userId: string, listener: (event: ChatRealtimeEvent) => void): () => void {
  const bus = getBus();
  ensurePgListener();
  const key = `chat:${userId}`;
  bus.emitter.on(key, listener);
  return () => {
    bus.emitter.off(key, listener);
  };
}

/**
 * Publishes a real-time chat event to all target user IDs both locally (<1ms) and across
 * other server instances via PostgreSQL `pg_notify`.
 */
export async function publishChatEvent(
  db: Database,
  targetUserIds: string[],
  event: ChatRealtimeEvent,
): Promise<void> {
  const uniqueTargets = [...new Set(targetUserIds.filter(Boolean))];
  if (uniqueTargets.length === 0) return;

  const bus = getBus();
  const stamped: ChatRealtimeEvent = { ...event, ts: event.ts ?? new Date().toISOString() };

  // 1. Immediate in-process dispatch (<1ms)
  for (const uid of uniqueTargets) {
    bus.emitter.emit(`chat:${uid}`, stamped);
  }

  // 2. Cross-instance fan-out via PG NOTIFY (truncate oversize payloads to lightweight sync trigger)
  try {
    let envelope: PgNotifyEnvelope = { origin: bus.instanceId, targets: uniqueTargets, event: stamped };
    let serialized = JSON.stringify(envelope);
    if (Buffer.byteLength(serialized, "utf8") > MAX_NOTIFY_BYTES) {
      envelope = {
        origin: bus.instanceId,
        targets: uniqueTargets,
        event: {
          type: "message:sync",
          conversationId: stamped.conversationId,
          messageId: stamped.messageId,
          ts: stamped.ts,
        },
      };
      serialized = JSON.stringify(envelope);
    }
    await db.execute(sql`select pg_notify(${CHANNEL}, ${serialized})`);
  } catch (error) {
    log.warn("Chat pg_notify failed (local subscribers already notified)", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** Tracks active SSE connections per userId for real-time online presence. */
export function markUserOnline(userId: string): boolean {
  const bus = getBus();
  const prev = bus.onlineCounts.get(userId) ?? 0;
  bus.onlineCounts.set(userId, prev + 1);
  return prev === 0;
}

export function markUserOffline(userId: string): boolean {
  const bus = getBus();
  const prev = bus.onlineCounts.get(userId) ?? 0;
  if (prev <= 1) {
    bus.onlineCounts.delete(userId);
    return prev === 1;
  }
  bus.onlineCounts.set(userId, prev - 1);
  return false;
}

export function isUserOnline(userId: string): boolean {
  return (getBus().onlineCounts.get(userId) ?? 0) > 0;
}
