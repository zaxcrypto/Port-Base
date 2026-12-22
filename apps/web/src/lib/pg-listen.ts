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

interface SharedListenState {
  client: Client | null;
  pendingClient: Client | null;
  connecting: boolean;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  handlers: Map<string, (payload: string) => void>;
  /** Reference count of active SSE subscribers across every channel. */
  subscriberCount: number;
  /** Bumped on teardown/reset so late connect callbacks never resurrect a dropped socket. */
  generation: number;
  /** Consecutive failed (re)connects, for backoff; reset once a connection is up. */
  failures?: number;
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
      reconnectTimer: null,
      handlers: new Map(),
      subscriberCount: 0,
      generation: 0,
    };
  }
  return globalForPgListen.__fazerPgListen;
}

function clearReconnectTimer(bus: SharedListenState): void {
  if (!bus.reconnectTimer) return;
  clearTimeout(bus.reconnectTimer);
  bus.reconnectTimer = null;
}

function destroyClient(client: Client | null): void {
  if (!client) return;
  client.removeAllListeners();
  void client.end().catch(() => {});
}

function closeConnection(bus: SharedListenState, reason: string): void {
  bus.generation += 1;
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
  if (bus.subscriberCount <= 0 || bus.handlers.size === 0 || bus.reconnectTimer) return;
  bus.failures = (bus.failures ?? 0) + 1;
  const delayMs = listenReconnectDelayMs(bus.failures);
  bus.reconnectTimer = setTimeout(() => {
    bus.reconnectTimer = null;
    connect(bus);
  }, delayMs);
  bus.reconnectTimer.unref?.();
}

function connect(bus: SharedListenState): void {
  // Never connect without an active subscriber, and never bypass a scheduled retry backoff.
  if (bus.client || bus.connecting || bus.reconnectTimer || bus.subscriberCount <= 0 || bus.handlers.size === 0) {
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

  const isStale = () => bus.generation !== gen;

  const teardown = (shouldReconnect: boolean) => {
    if (bus.client === client) bus.client = null;
    if (bus.pendingClient === client) bus.pendingClient = null;
    destroyClient(client);
    if (shouldReconnect && !isStale() && bus.subscriberCount > 0) {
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
    if (!msg.channel || !msg.payload) return;
    const handler = bus.handlers.get(msg.channel);
    if (!handler) return;
    try {
      handler(msg.payload);
    } catch (error) {
      log.warn("PG LISTEN channel handler failed", {
        channel: msg.channel,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  const listened = new Set<string>();
  let connectTimer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    connectTimer = setTimeout(() => {
      reject(new Error(`PG LISTEN connect timed out after ${PG_LISTEN_CONNECT_TIMEOUT_MS}ms`));
    }, PG_LISTEN_CONNECT_TIMEOUT_MS);
    connectTimer.unref?.();
  });

  const connectAndListen = (async () => {
    await client.connect();
    if (isStale() || bus.subscriberCount <= 0) return;
    // Re-listen every registered channel on the (re)connection - Postgres forgets
    // LISTEN registrations when the socket drops.
    for (const channel of bus.handlers.keys()) {
      await client.query(`LISTEN ${channel}`);
      listened.add(channel);
      if (isStale() || bus.subscriberCount <= 0) return;
    }
  })();

  void Promise.race([connectAndListen, timeoutPromise])
    .then(async () => {
      if (connectTimer) {
        clearTimeout(connectTimer);
        connectTimer = null;
      }
      if (isStale() || bus.subscriberCount <= 0) {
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
        channels: listened.size,
      });
      // A channel registered while the connect was still in flight missed the first pass;
      // subscribe it now instead of waiting for a reconnect.
      for (const channel of bus.handlers.keys()) {
        if (listened.has(channel)) continue;
        await client.query(`LISTEN ${channel}`).catch(() => {});
      }
    })
    .catch((err) => {
      if (connectTimer) {
        clearTimeout(connectTimer);
        connectTimer = null;
      }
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
 * when the last subscriber disconnects, pending/active connections and reconnect timers are
 * torn down immediately.
 */
export function listenOnSharedPgConnection(channel: string, handler: (payload: string) => void): () => void {
  const bus = state();
  const alreadyRegistered = bus.handlers.has(channel);
  bus.handlers.set(channel, handler);
  bus.subscriberCount += 1;

  if (!alreadyRegistered && bus.client) {
    // Connection already up: subscribe just this channel incrementally.
    const active = bus.client;
    void active.query(`LISTEN ${channel}`).catch((error) => {
      if (bus.client !== active) return;
      log.warn("Incremental PG LISTEN failed; reconnecting", {
        channel,
        error: error instanceof Error ? error.message : String(error),
        subscriberCount: bus.subscriberCount,
      });
      bus.client = null;
      destroyClient(active);
      scheduleReconnect(bus);
    });
  } else {
    connect(bus);
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    bus.subscriberCount = Math.max(0, bus.subscriberCount - 1);
    if (bus.subscriberCount === 0) {
      closeConnection(bus, "last_subscriber_disconnected");
    }
  };
}

/** Diagnostic snapshot for tests and observability. */
export function getSharedPgListenSnapshot(): {
  connected: boolean;
  connecting: boolean;
  hasReconnectTimer: boolean;
  subscriberCount: number;
  channelCount: number;
} {
  const bus = state();
  return {
    connected: bus.client !== null,
    connecting: bus.connecting,
    hasReconnectTimer: bus.reconnectTimer !== null,
    subscriberCount: bus.subscriberCount,
    channelCount: bus.handlers.size,
  };
}

/** Test-only: drop the shared connection state so each test starts clean. */
export function resetSharedPgListenForTests(): void {
  const bus = state();
  bus.handlers.clear();
  bus.subscriberCount = 0;
  closeConnection(bus, "test_reset");
}
