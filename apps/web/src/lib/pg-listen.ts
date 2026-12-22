import { Client } from "pg";
import { databaseListenUrl } from "@/db/client";
import { log } from "./log";

/**
 * One shared PostgreSQL LISTEN connection per server instance, multiplexed across every
 * realtime channel (chat, wallet). Before this, chat-events and wallet-events each held
 * their own session-mode connection open for the life of the instance - and session-mode
 * connections each pin one scarce Postgres backend permanently (Supabase max_connections
 * is 60, minus what Supavisor and Supabase's own services already use). Two backends per
 * instance times a handful of warm serverless instances starved the transaction pooler,
 * which then queued new clients past the connection timeout and bursted user-facing
 * "Failed query" 500s. One connection halves that permanent footprint; every channel the
 * instance listens to now travels over it.
 */

interface SharedListenState {
  client: Client | null;
  connecting: boolean;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  handlers: Map<string, (payload: string) => void>;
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
      connecting: false,
      reconnectTimer: null,
      handlers: new Map(),
    };
  }
  return globalForPgListen.__fazerPgListen;
}

function scheduleReconnect(bus: SharedListenState): void {
  if (bus.reconnectTimer) return;
  bus.failures = (bus.failures ?? 0) + 1;
  bus.reconnectTimer = setTimeout(() => {
    bus.reconnectTimer = null;
    connect(bus);
  }, listenReconnectDelayMs(bus.failures));
  bus.reconnectTimer.unref?.();
}

function connect(bus: SharedListenState): void {
  // A new subscriber must not bypass a retry already scheduled after a timeout.
  if (bus.client || bus.connecting || bus.reconnectTimer || bus.handlers.size === 0) return;

  let url: string;
  try {
    url = databaseListenUrl();
  } catch {
    return;
  }

  bus.connecting = true;
  const client = new Client({ connectionString: url });

  const teardown = () => {
    if (bus.client === client) bus.client = null;
    client.removeAllListeners();
    void client.end().catch(() => {});
    scheduleReconnect(bus);
  };

  client.on("error", (err) => {
    log.warn("Shared PG LISTEN connection error; reconnecting", { error: err.message });
    teardown();
  });

  client.on("end", () => {
    teardown();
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
  void client
    .connect()
    .then(async () => {
      // Re-listen every registered channel on the (re)connection - Postgres forgets
      // LISTEN registrations when the socket drops.
      for (const channel of bus.handlers.keys()) {
        await client.query(`LISTEN ${channel}`);
        listened.add(channel);
      }
    })
    .then(async () => {
      bus.client = client;
      bus.connecting = false;
      bus.failures = 0;
      // A channel registered while the connect was still in flight missed the first pass;
      // subscribe it now instead of waiting for a reconnect.
      for (const channel of bus.handlers.keys()) {
        if (listened.has(channel)) continue;
        await client.query(`LISTEN ${channel}`).catch(() => {});
      }
    })
    .catch((err) => {
      bus.connecting = false;
      log.warn("Shared PG LISTEN connect failed", { error: err instanceof Error ? err.message : String(err) });
      void client.end().catch(() => {});
      scheduleReconnect(bus);
    });
}

/**
 * Registers a payload handler for a LISTEN channel and makes sure the shared connection
 * exists. Registration is permanent for the process lifetime (channels are fixed constants),
 * so no deregistration is needed. Adding a channel after the connection is up triggers a
 * reconnect-free incremental LISTEN.
 */
export function listenOnSharedPgConnection(channel: string, handler: (payload: string) => void): void {
  const bus = state();
  const alreadyRegistered = bus.handlers.has(channel);
  bus.handlers.set(channel, handler);
  if (!alreadyRegistered && bus.client) {
    // Connection already up: subscribe just this channel incrementally.
    void bus.client.query(`LISTEN ${channel}`).catch((error) => {
      log.warn("Incremental PG LISTEN failed; reconnecting", {
        channel,
        error: error instanceof Error ? error.message : String(error),
      });
      const client = bus.client;
      if (client) {
        bus.client = null;
        client.removeAllListeners();
        void client.end().catch(() => {});
      }
      scheduleReconnect(bus);
    });
    return;
  }
  connect(bus);
}

/** Test-only: drop the shared connection state so each test starts clean. */
export function resetSharedPgListenForTests(): void {
  const bus = state();
  bus.handlers.clear();
  if (bus.reconnectTimer) {
    clearTimeout(bus.reconnectTimer);
    bus.reconnectTimer = null;
  }
  const client = bus.client;
  bus.client = null;
  bus.connecting = false;
  if (client) {
    client.removeAllListeners();
    void client.end().catch(() => {});
  }
}
