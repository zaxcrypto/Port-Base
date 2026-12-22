import { Client } from "pg";
import { databaseListenUrl } from "@/db/client";
import { log } from "./log";

/**
 * One shared PostgreSQL LISTEN connection per server instance, multiplexed across every
 * realtime channel (chat, wallet) - and strictly scoped to the lifetime of active realtime
 * subscribers.
 *
 * Before this lifecycle fix, session-mode LISTEN connections stayed pinned (and kept
 * retrying) even after the last SSE subscriber disconnected, and webhook publishers opened
 * LISTEN connections with zero subscribers. In serverless instances that meant suspended
 * background SCRAM handshakes causing EAUTHTIMEOUT / SCRAM timeouts on Supavisor.
 */

export const PG_LISTEN_CONNECT_TIMEOUT_MS = 6_000;

interface ChannelEntry {
  handler: (payload: string) => void;
  subscribers: number;
}

interface ClientChannelMeta {
  listened: Set<string>;
  ops: Map<string, Promise<void>>;
}

interface SharedListenState {
  client: Client | null;
  pendingClient: Client | null;
  connecting: boolean;
  connectTimer: ReturnType<typeof setTimeout> | null;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  channels: Map<string, ChannelEntry>;
  /** Reference count of active SSE subscribers across every channel. */
  subscriberCount: number;
  /** Bumped on teardown/reset so late connect callbacks never resurrect a dropped socket. */
  generation: number;
  /** Consecutive failed (re)connects, for backoff; reset once a connection is up. */
  failures?: number;
}

const destroyedClients = new WeakSet<Client>();
const clientChannelMeta = new WeakMap<Client, ClientChannelMeta>();

function getClientMeta(client: Client): ClientChannelMeta {
  let meta = clientChannelMeta.get(client);
  if (!meta) {
    meta = { listened: new Set(), ops: new Map() };
    clientChannelMeta.set(client, meta);
  }
  return meta;
}

/** 3s, 6s, 12s ... capped at 60s, with jitter, so a starved pooler is not hammered by every warm instance. */
export function listenReconnectDelayMs(failures: number, random: () => number = Math.random): number {
  const base = Math.min(60_000, 3_000 * 2 ** Math.max(0, failures - 1));
  return Math.round(base * (0.8 + random() * 0.4));
}

const globalForPgListen = globalThis as unknown as { __fazerPgListen?: SharedListenState };

function state(): SharedListenState {
  if (!globalForPgListen.__fazerPgListen) {
    globalForPgListen.__fazerPgListen = {
      client: null,
      pendingClient: null,
      connecting: false,
      connectTimer: null,
      reconnectTimer: null,
      channels: new Map(),
      subscriberCount: 0,
      generation: 0,
    };
  }
  return globalForPgListen.__fazerPgListen;
}

function clearConnectTimer(bus: SharedListenState, timer?: ReturnType<typeof setTimeout> | null): void {
  if (timer) {
    clearTimeout(timer);
    if (bus.connectTimer === timer) bus.connectTimer = null;
    return;
  }
  if (!bus.connectTimer) return;
  clearTimeout(bus.connectTimer);
  bus.connectTimer = null;
}

function clearReconnectTimer(bus: SharedListenState): void {
  if (!bus.reconnectTimer) return;
  clearTimeout(bus.reconnectTimer);
  bus.reconnectTimer = null;
}

function destroyClient(client: Client | null): void {
  if (!client || destroyedClients.has(client)) return;
  destroyedClients.add(client);
  client.removeAllListeners();
  void client.end().catch(() => {});
}

function closeConnection(bus: SharedListenState, reason: string): void {
  bus.generation += 1;
  clearConnectTimer(bus);
  clearReconnectTimer(bus);
  const active = bus.client;
  const pending = bus.pendingClient;
  bus.client = null;
  bus.pendingClient = null;
  bus.connecting = false;
  bus.failures = 0;
  if (active) destroyClient(active);
  if (pending && pending !== active) destroyClient(pending);
  if (active || pending) {
    log.info("Shared PG LISTEN connection closed", {
      reason,
      subscriberCount: bus.subscriberCount,
    });
  }
}

function scheduleReconnect(bus: SharedListenState): void {
  if (bus.subscriberCount <= 0 || bus.channels.size === 0 || bus.reconnectTimer) return;
  bus.failures = (bus.failures ?? 0) + 1;
  const delayMs = listenReconnectDelayMs(bus.failures);
  bus.reconnectTimer = setTimeout(() => {
    bus.reconnectTimer = null;
    connect(bus);
  }, delayMs);
  bus.reconnectTimer.unref?.();
}

function syncChannelState(bus: SharedListenState, client: Client, channel: string): void {
  if (bus.client !== client) return;
  const meta = getClientMeta(client);
  if (meta.ops.has(channel)) return;

  const task = (async () => {
    try {
      while (bus.client === client) {
        const want = bus.channels.has(channel);
        const have = meta.listened.has(channel);
        if (want === have) break;

        if (want) {
          await client.query(`LISTEN ${channel}`);
          if (bus.client !== client) return;
          meta.listened.add(channel);
        } else {
          await client.query(`UNLISTEN ${channel}`);
          if (bus.client !== client) return;
          meta.listened.delete(channel);
        }
      }
    } catch (error) {
      if (bus.client !== client) return;
      const want = bus.channels.has(channel);
      log.warn(want ? "Incremental PG LISTEN failed; reconnecting" : "PG UNLISTEN failed; reconnecting", {
        channel,
        error: error instanceof Error ? error.message : String(error),
        subscriberCount: bus.subscriberCount,
      });
      bus.generation += 1;
      bus.client = null;
      destroyClient(client);
      scheduleReconnect(bus);
    } finally {
      meta.ops.delete(channel);
      // If desired state flipped while exiting the catch/finally boundary, re-sync on the live client.
      if (bus.client === client && bus.channels.has(channel) !== meta.listened.has(channel)) {
        syncChannelState(bus, client, channel);
      }
    }
  })();

  meta.ops.set(channel, task);
}

function connect(bus: SharedListenState): void {
  // Never connect without an active subscriber, and never bypass a scheduled retry backoff.
  if (bus.client || bus.connecting || bus.reconnectTimer || bus.subscriberCount <= 0 || bus.channels.size === 0) {
    return;
  }

  let url: string;
  try {
    url = databaseListenUrl();
  } catch {
    return;
  }

  const gen = ++bus.generation;
  const startedAt = Date.now();
  bus.connecting = true;
  const client = new Client({
    connectionString: url,
    connectionTimeoutMillis: PG_LISTEN_CONNECT_TIMEOUT_MS,
  });
  bus.pendingClient = client;
  const meta = getClientMeta(client);

  const isStale = () => bus.generation !== gen || (bus.pendingClient !== client && bus.client !== client);

  const teardown = (shouldReconnect: boolean) => {
    clearConnectTimer(bus, attemptTimer);
    const ownsState = !isStale();
    if (bus.client === client) bus.client = null;
    if (bus.pendingClient === client) {
      bus.pendingClient = null;
      bus.connecting = false;
    }
    destroyClient(client);
    if (shouldReconnect && ownsState && bus.subscriberCount > 0 && bus.channels.size > 0) {
      scheduleReconnect(bus);
    }
  };

  client.on("error", (err) => {
    if (isStale()) return;
    log.warn("Shared PG LISTEN connection error; reconnecting", {
      error: err.message,
      subscriberCount: bus.subscriberCount,
    });
    teardown(true);
  });

  client.on("end", () => {
    if (isStale()) return;
    teardown(true);
  });

  client.on("notification", (msg) => {
    if (bus.client !== client || !msg.channel || !msg.payload) return;
    const entry = bus.channels.get(msg.channel);
    if (!entry) return;
    try {
      entry.handler(msg.payload);
    } catch (error) {
      log.warn("PG LISTEN channel handler failed", {
        channel: msg.channel,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  let attemptTimer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    attemptTimer = setTimeout(() => {
      reject(new Error(`PG LISTEN connect timed out after ${PG_LISTEN_CONNECT_TIMEOUT_MS}ms`));
    }, PG_LISTEN_CONNECT_TIMEOUT_MS);
    attemptTimer.unref?.();
    bus.connectTimer = attemptTimer;
  });

  const connectAndListen = (async () => {
    await client.connect();
    if (isStale() || bus.subscriberCount <= 0 || bus.channels.size === 0) return;
    // Re-listen every registered channel on the (re)connection - Postgres forgets
    // LISTEN registrations when the socket drops.
    for (const channel of Array.from(bus.channels.keys())) {
      if (isStale() || bus.subscriberCount <= 0) return;
      if (!bus.channels.has(channel)) continue;
      await client.query(`LISTEN ${channel}`);
      if (isStale() || bus.subscriberCount <= 0) return;
      meta.listened.add(channel);
    }
  })();

  void Promise.race([connectAndListen, timeoutPromise])
    .then(() => {
      clearConnectTimer(bus, attemptTimer);
      if (isStale()) {
        destroyClient(client);
        return;
      }
      if (bus.subscriberCount <= 0 || bus.channels.size === 0) {
        if (bus.pendingClient === client) bus.pendingClient = null;
        bus.connecting = false;
        destroyClient(client);
        return;
      }
      bus.pendingClient = null;
      bus.client = client;
      bus.connecting = false;
      bus.failures = 0;
      log.info("Shared PG LISTEN connected", {
        durationMs: Date.now() - startedAt,
        subscriberCount: bus.subscriberCount,
        channels: meta.listened.size,
      });
      // Reconcile any channel added or removed while the connect was still in flight.
      const toSync = new Set<string>([...meta.listened, ...bus.channels.keys()]);
      for (const channel of toSync) {
        if (bus.channels.has(channel) !== meta.listened.has(channel)) {
          syncChannelState(bus, client, channel);
        }
      }
    })
    .catch((err) => {
      clearConnectTimer(bus, attemptTimer);
      if (isStale()) {
        destroyClient(client);
        return;
      }
      if (bus.pendingClient === client) bus.pendingClient = null;
      bus.connecting = false;
      log.warn("Shared PG LISTEN connect failed", {
        error: err instanceof Error ? err.message : String(err),
        durationMs: Date.now() - startedAt,
        subscriberCount: bus.subscriberCount,
      });
      destroyClient(client);
      scheduleReconnect(bus);
    });
}

/**
 * Registers a payload handler for a LISTEN channel and retains one active subscriber slot
 * on the shared connection. Call the returned release function when that subscriber leaves;
 * when a channel's last subscriber leaves, its handler is removed and UNLISTEN runs safely;
 * when the last subscriber overall disconnects, pending/active connections and timers are
 * torn down immediately.
 */
export function listenOnSharedPgConnection(channel: string, handler: (payload: string) => void): () => void {
  const bus = state();
  const existing = bus.channels.get(channel);
  const wasInactive = !existing;
  if (existing) {
    existing.handler = handler;
    existing.subscribers += 1;
  } else {
    bus.channels.set(channel, { handler, subscribers: 1 });
  }
  bus.subscriberCount += 1;

  if (bus.client) {
    if (wasInactive || !getClientMeta(bus.client).listened.has(channel)) {
      syncChannelState(bus, bus.client, channel);
    }
  } else {
    connect(bus);
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    bus.subscriberCount = Math.max(0, bus.subscriberCount - 1);

    const entry = bus.channels.get(channel);
    let channelBecameEmpty = false;
    if (entry) {
      entry.subscribers = Math.max(0, entry.subscribers - 1);
      if (entry.subscribers === 0) {
        bus.channels.delete(channel);
        channelBecameEmpty = true;
      }
    }

    if (bus.subscriberCount === 0) {
      closeConnection(bus, "last_subscriber_disconnected");
    } else if (channelBecameEmpty && bus.client) {
      syncChannelState(bus, bus.client, channel);
    }
  };
}

/** Diagnostic snapshot for tests and observability. */
export function getSharedPgListenSnapshot(): {
  connected: boolean;
  connecting: boolean;
  hasReconnectTimer: boolean;
  hasConnectTimer: boolean;
  subscriberCount: number;
  channelCount: number;
} {
  const bus = state();
  return {
    connected: bus.client !== null,
    connecting: bus.connecting,
    hasReconnectTimer: bus.reconnectTimer !== null,
    hasConnectTimer: bus.connectTimer !== null,
    subscriberCount: bus.subscriberCount,
    channelCount: bus.channels.size,
  };
}

/** Test-only: drop the shared connection state so each test starts clean. */
export function resetSharedPgListenForTests(): void {
  const bus = state();
  bus.channels.clear();
  bus.subscriberCount = 0;
  closeConnection(bus, "test_reset");
}
