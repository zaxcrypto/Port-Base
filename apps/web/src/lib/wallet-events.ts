import { EventEmitter } from "node:events";
import { sql } from "drizzle-orm";
import { db } from "@/db/client";
import { log } from "./log";
import { listenOnSharedPgConnection } from "./pg-listen";
import { deleteWalletBalanceSnapshotsForUser } from "./wallet-balance-cache";
import { deleteWalletLkgSnapshotsForUser } from "./wallet-lkg-store";
import { deleteWalletRouteSyncEntriesForUser } from "./wallet-route-sync";
import type { NetworkMode } from "./network-mode";

/**
 * Multi-instance real-time pub/sub bus for wallet balance and notification events.
 *
 * Wakes `/api/wallet/stream` SSE connections immediately when a Circle webhook
 * (`transactions.*`) or an internal wallet action (bridge burn/claim, payment, gateway
 * mint) changes a user's on-chain balance, eliminating aggressive RPC polling.
 *
 * Serverless instances are isolated processes, so a plain in-process emitter means the
 * instance that receives the Circle webhook is almost never the instance holding the
 * user's SSE connection - the exact cause of deposits sometimes not appearing live.
 * This bus mirrors the proven chat-events design: instant in-process dispatch locally,
 * plus PostgreSQL `LISTEN/NOTIFY` fan-out (~15-40ms) so every instance re-emits to its
 * own connected streams. Zero extra infrastructure (no Redis/Pusher needed).
 */

export interface WalletNotificationEvent {
  unreadCount: number;
  notificationId?: string;
  createdAt?: string;
  category?: string;
  /** True when the user permanently cleared all notifications in this network mode. */
  cleared?: boolean;
  /** The network the unread count belongs to; absent means the stream's own mode may accept it. */
  networkMode?: NetworkMode;
}

interface WalletBusEnvelope {
  origin: string;
  userId: string;
  kind: "balance" | "notification" | "lock";
  payload?: WalletNotificationEvent;
}

const CHANNEL = "fazer_wallet_events";
const MAX_NOTIFY_BYTES = 6_500;

interface WalletBusState {
  instanceId: string;
  emitter: EventEmitter;
  listening: boolean;
}

const globalForWalletEvents = globalThis as unknown as { __fazerWalletBus?: WalletBusState };

function getBus(): WalletBusState {
  if (!globalForWalletEvents.__fazerWalletBus) {
    const emitter = new EventEmitter();
    emitter.setMaxListeners(0);
    globalForWalletEvents.__fazerWalletBus = {
      instanceId: `${process.pid}-${Math.random().toString(36).slice(2, 10)}`,
      emitter,
      listening: false,
    };
  }
  return globalForWalletEvents.__fazerWalletBus;
}

function retainPgListener(): () => void {
  const bus = getBus();
  return listenOnSharedPgConnection(CHANNEL, (payload) => {
    try {
      const envelope = JSON.parse(payload) as WalletBusEnvelope;
      if (envelope.origin === bus.instanceId) return; // Already dispatched locally
      dispatchLocal(envelope);
    } catch {
      // Malformed notification payload; ignore safely
    }
  });
}

function balanceChannel(userId: string): string {
  return `wallet:${userId}`;
}

function notificationChannel(userId: string): string {
  return `wallet-notif:${userId}`;
}

function lockChannel(userId: string): string {
  return `wallet-lock:${userId}`;
}

function dispatchLocal(envelope: WalletBusEnvelope): void {
  const bus = getBus();
  if (envelope.kind === "balance") {
    // Every instance that learns of a balance-changing event drops its cached snapshot for
    // the user, so a later cache-first SSE connect can never replay a pre-event balance as
    // "fresh" - it revalidates against the chain instead. This is what stops the rotate-
    // to-stale-instance overwrite (balance bumping up, then reverting on the next connect).
    deleteWalletBalanceSnapshotsForUser(envelope.userId);
    deleteWalletRouteSyncEntriesForUser(envelope.userId);
    bus.emitter.emit(balanceChannel(envelope.userId));
  } else if (envelope.kind === "notification" && envelope.payload) {
    bus.emitter.emit(notificationChannel(envelope.userId), envelope.payload);
  } else if (envelope.kind === "lock") {
    bus.emitter.emit(lockChannel(envelope.userId));
  }
}

/**
 * Dispatches locally in-process right away, then publishes one `pg_notify` so sibling
 * instances dispatch to their own SSE subscribers. The publish is awaited inside the
 * returned promise so critical callers (the Circle webhook) can finish it before the
 * serverless response completes; user-action callers may ignore it safely.
 */
async function publish(envelope: Omit<WalletBusEnvelope, "origin">): Promise<void> {
  const bus = getBus();
  const full: WalletBusEnvelope = { ...envelope, origin: bus.instanceId };
  dispatchLocal(full);
  try {
    // The persisted LKG row is invalidated once here on the publishing instance (the in-memory
    // drop above runs on every instance via dispatchLocal): a cold connect after this event
    // must revalidate against the chain instead of replaying a pre-event Postgres snapshot.
    const lkgDrop =
      envelope.kind === "balance" ? deleteWalletLkgSnapshotsForUser(db(), envelope.userId) : Promise.resolve();
    const serialized = JSON.stringify(full);
    if (Buffer.byteLength(serialized, "utf8") > MAX_NOTIFY_BYTES) {
      await lkgDrop;
      return;
    }
    await Promise.all([db().execute(sql`select pg_notify(${CHANNEL}, ${serialized})`), lkgDrop]);
  } catch (error) {
    log.warn("Wallet pg_notify failed (local subscribers already notified)", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Emits a balance-change nudge for a user: locally synchronously for same-instance
 * streams, and across instances via pg_notify. Returns the cross-instance publish
 * promise - the webhook handler awaits it so the fan-out completes before freeze.
 */
export function emitWalletBalanceEvent(userId: string): Promise<void> {
  return publish({ userId, kind: "balance" });
}

export function subscribeWalletBalanceEvents(userId: string, listener: () => void): () => void {
  const bus = getBus();
  const releasePg = retainPgListener();
  const key = balanceChannel(userId);
  bus.emitter.on(key, listener);
  return () => {
    bus.emitter.off(key, listener);
    releasePg();
  };
}

export function emitWalletNotificationEvent(userId: string, payload: WalletNotificationEvent): Promise<void> {
  return publish({ userId, kind: "notification", payload });
}

export function subscribeWalletNotificationEvents(
  userId: string,
  listener: (payload: WalletNotificationEvent) => void,
): () => void {
  const bus = getBus();
  const releasePg = retainPgListener();
  const key = notificationChannel(userId);
  bus.emitter.on(key, listener);
  return () => {
    bus.emitter.off(key, listener);
    releasePg();
  };
}

/**
 * Emits an App Lock event for a user so every open SSE stream for them closes at once on
 * every instance - a locked session must never keep receiving balance or notification data.
 */
export function emitWalletLockEvent(userId: string): Promise<void> {
  return publish({ userId, kind: "lock" });
}

export function subscribeWalletLockEvents(userId: string, listener: () => void): () => void {
  const bus = getBus();
  const releasePg = retainPgListener();
  const key = lockChannel(userId);
  bus.emitter.on(key, listener);
  return () => {
    bus.emitter.off(key, listener);
    releasePg();
  };
}
