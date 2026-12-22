import { readFileSync } from "node:fs";
import path from "node:path";
import type { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type MockClient = EventEmitter & {
  connect: ReturnType<typeof vi.fn>;
  query: ReturnType<typeof vi.fn>;
  end: ReturnType<typeof vi.fn>;
  connectionTimeoutMillis?: number;
};

const state = vi.hoisted(() => ({
  createdClients: [] as MockClient[],
  connectImpl: async (): Promise<void> => {},
}));

vi.mock("pg", async () => {
  const { EventEmitter: EE } = await import("node:events");
  class FakeClient extends EE {
    connect: ReturnType<typeof vi.fn>;
    query: ReturnType<typeof vi.fn>;
    end: ReturnType<typeof vi.fn>;
    connectionTimeoutMillis?: number;

    constructor(opts?: { connectionTimeoutMillis?: number }) {
      super();
      this.connectionTimeoutMillis = opts?.connectionTimeoutMillis;
      this.connect = vi.fn(() => state.connectImpl());
      this.query = vi.fn(async () => ({ rows: [] }));
      this.end = vi.fn(async () => {});
      state.createdClients.push(this);
    }
  }
  return { Client: FakeClient };
});

vi.mock("@/db/client", () => ({
  databaseListenUrl: () => "postgres://user:pass@localhost:5432/postgres",
}));

import {
  getSharedPgListenSnapshot,
  listenOnSharedPgConnection,
  listenReconnectDelayMs,
  PG_LISTEN_CONNECT_TIMEOUT_MS,
  resetSharedPgListenForTests,
} from "./pg-listen";

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("pg-listen subscriber-scoped lifecycle", () => {
  beforeEach(() => {
    state.createdClients.length = 0;
    state.connectImpl = async () => {};
    resetSharedPgListenForTests();
  });

  afterEach(() => {
    resetSharedPgListenForTests();
    vi.useRealTimers();
  });

  it("connects only when a subscriber joins, shares one client, and closes when the last leaves", async () => {
    expect(state.createdClients).toHaveLength(0);
    expect(getSharedPgListenSnapshot().subscriberCount).toBe(0);

    const release1 = listenOnSharedPgConnection("fazer_wallet_events", () => {});
    expect(state.createdClients).toHaveLength(1);
    expect(state.createdClients[0]!.connectionTimeoutMillis).toBe(PG_LISTEN_CONNECT_TIMEOUT_MS);

    await flush();
    expect(getSharedPgListenSnapshot().connected).toBe(true);
    expect(getSharedPgListenSnapshot().subscriberCount).toBe(1);

    const release2 = listenOnSharedPgConnection("fazer_chat_events", () => {});
    await flush();
    expect(state.createdClients).toHaveLength(1);
    expect(getSharedPgListenSnapshot().subscriberCount).toBe(2);

    // First release keeps the shared connection open for the remaining subscriber.
    release1();
    // Double release is strictly idempotent.
    release1();
    expect(getSharedPgListenSnapshot().subscriberCount).toBe(1);
    expect(getSharedPgListenSnapshot().connected).toBe(true);
    expect(state.createdClients[0]!.end).not.toHaveBeenCalled();

    // Last release immediately closes the connection and drops subscriberCount to 0.
    release2();
    expect(getSharedPgListenSnapshot().subscriberCount).toBe(0);
    expect(getSharedPgListenSnapshot().connected).toBe(false);
    expect(state.createdClients[0]!.end).toHaveBeenCalledTimes(1);
  });

  it("cancels an in-flight connect when the last subscriber disconnects mid-handshake", async () => {
    let resolveConnect!: () => void;
    state.connectImpl = () =>
      new Promise<void>((resolve) => {
        resolveConnect = resolve;
      });

    const release = listenOnSharedPgConnection("fazer_wallet_events", () => {});
    expect(state.createdClients).toHaveLength(1);
    expect(getSharedPgListenSnapshot().connecting).toBe(true);

    release();
    expect(getSharedPgListenSnapshot().subscriberCount).toBe(0);
    expect(getSharedPgListenSnapshot().connecting).toBe(false);
    expect(state.createdClients[0]!.end).toHaveBeenCalledTimes(1);

    // Late resolution from the abandoned handshake must not resurrect the connection.
    resolveConnect();
    await flush();
    expect(getSharedPgListenSnapshot().connected).toBe(false);
    expect(getSharedPgListenSnapshot().hasReconnectTimer).toBe(false);
  });

  it("times out a hung handshake after PG_LISTEN_CONNECT_TIMEOUT_MS and cancels reconnect when unsubscribed", async () => {
    vi.useFakeTimers();
    state.connectImpl = () => new Promise<void>(() => {});

    const release = listenOnSharedPgConnection("fazer_wallet_events", () => {});
    expect(state.createdClients).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(PG_LISTEN_CONNECT_TIMEOUT_MS + 10);
    expect(getSharedPgListenSnapshot().connected).toBe(false);
    expect(getSharedPgListenSnapshot().connecting).toBe(false);
    expect(getSharedPgListenSnapshot().hasReconnectTimer).toBe(true);
    expect(state.createdClients[0]!.end).toHaveBeenCalled();

    // Disconnecting the last subscriber cancels the scheduled reconnect timer immediately.
    release();
    expect(getSharedPgListenSnapshot().hasReconnectTimer).toBe(false);
    await vi.advanceTimersByTimeAsync(65_000);
    expect(state.createdClients).toHaveLength(1);
  });

  it("keeps exponential backoff with jitter bounded at 60s", () => {
    expect(listenReconnectDelayMs(1, () => 0.5)).toBe(3_000);
    expect(listenReconnectDelayMs(2, () => 0.5)).toBe(6_000);
    expect(listenReconnectDelayMs(10, () => 0.5)).toBe(60_000);
  });

  it("ensures wallet-events publish() never opens a PG LISTEN connection", () => {
    const src = readFileSync(path.resolve(__dirname, "wallet-events.ts"), "utf8");
    const publishBlock = src.slice(src.indexOf("async function publish("), src.indexOf("export function emitWalletBalanceEvent("));
    expect(publishBlock).not.toContain("ensurePgListener");
    expect(publishBlock).not.toContain("retainPgListener");
    expect(publishBlock).not.toContain("listenOnSharedPgConnection");
  });
});
