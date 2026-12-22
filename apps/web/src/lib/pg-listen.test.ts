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
  connectImpl: async (_client: MockClient): Promise<void> => {},
  queryImpl: async (_client: MockClient, _sql: string): Promise<{ rows: unknown[] }> => ({ rows: [] }),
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
      this.connect = vi.fn(() => state.connectImpl(this as unknown as MockClient));
      this.query = vi.fn((sql: string) => state.queryImpl(this as unknown as MockClient, sql));
      this.end = vi.fn(async () => {});
      state.createdClients.push(this as unknown as MockClient);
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
    state.queryImpl = async () => ({ rows: [] });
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

  it("issue #86: stale connect resolution never clears a newer connection's connecting state", async () => {
    const deferred = new Map<MockClient, { resolve: () => void; reject: (err: Error) => void }>();
    state.connectImpl = (client) =>
      new Promise<void>((resolve, reject) => {
        deferred.set(client, { resolve, reject });
      });

    // Start A, then release its last subscriber while A is still pending.
    const releaseA = listenOnSharedPgConnection("fazer_wallet_events", () => {});
    expect(state.createdClients).toHaveLength(1);
    const clientA = state.createdClients[0]!;
    releaseA();
    expect(getSharedPgListenSnapshot().connecting).toBe(false);
    expect(clientA.end).toHaveBeenCalledTimes(1);

    // Start B while A has not settled yet.
    const received: string[] = [];
    const releaseB = listenOnSharedPgConnection("fazer_wallet_events", (p) => received.push(p));
    expect(state.createdClients).toHaveLength(2);
    const clientB = state.createdClients[1]!;
    expect(getSharedPgListenSnapshot().connecting).toBe(true);

    // Resolve stale A while B is still pending; B must remain connecting.
    deferred.get(clientA)!.resolve();
    await flush();
    expect(getSharedPgListenSnapshot().connecting).toBe(true);
    expect(getSharedPgListenSnapshot().connected).toBe(false);
    expect(clientA.end).toHaveBeenCalledTimes(1);

    // A new subscriber joining now must share B, not create a third client.
    const releaseC = listenOnSharedPgConnection("fazer_chat_events", () => {});
    expect(state.createdClients).toHaveLength(2);

    // Resolving B connects it and delivers notifications.
    deferred.get(clientB)!.resolve();
    await flush();
    expect(getSharedPgListenSnapshot().connected).toBe(true);
    expect(getSharedPgListenSnapshot().connecting).toBe(false);

    clientB.emit("notification", { channel: "fazer_wallet_events", payload: "ok-from-B" });
    expect(received).toEqual(["ok-from-B"]);

    // Final release closes B cleanly with zero sockets or retries left.
    releaseB();
    expect(getSharedPgListenSnapshot().connected).toBe(true);
    releaseC();
    expect(getSharedPgListenSnapshot().connected).toBe(false);
    expect(getSharedPgListenSnapshot().hasReconnectTimer).toBe(false);
    expect(getSharedPgListenSnapshot().hasConnectTimer).toBe(false);
    expect(clientB.end).toHaveBeenCalledTimes(1);
  });

  it("issue #87: cancels the 6s connect deadline immediately on release and ends each client only once", async () => {
    vi.useFakeTimers();
    let resolveLate!: () => void;
    let rejectLate!: (err: Error) => void;

    state.connectImpl = () =>
      new Promise<void>((resolve) => {
        resolveLate = resolve;
      });

    const release1 = listenOnSharedPgConnection("fazer_wallet_events", () => {});
    const client1 = state.createdClients[0]!;
    expect(getSharedPgListenSnapshot().hasConnectTimer).toBe(true);
    expect(vi.getTimerCount()).toBe(1);

    // Immediate release must cancel the 6s deadline timer completely.
    release1();
    expect(getSharedPgListenSnapshot().hasConnectTimer).toBe(false);
    expect(getSharedPgListenSnapshot().hasReconnectTimer).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(client1.end).toHaveBeenCalledTimes(1);

    // Late resolve must not call end() a second time or schedule any timer.
    resolveLate();
    await Promise.resolve();
    await Promise.resolve();
    expect(client1.end).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    // Same for late rejection after immediate release.
    state.connectImpl = () =>
      new Promise<void>((_, reject) => {
        rejectLate = reject;
      });
    const release2 = listenOnSharedPgConnection("fazer_wallet_events", () => {});
    const client2 = state.createdClients[1]!;
    release2();
    expect(vi.getTimerCount()).toBe(0);
    expect(client2.end).toHaveBeenCalledTimes(1);

    rejectLate(new Error("late auth failure"));
    await Promise.resolve();
    await Promise.resolve();
    expect(client2.end).toHaveBeenCalledTimes(1);
    expect(getSharedPgListenSnapshot().hasReconnectTimer).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("issue #88: tracks active subscribers per channel, UNLISTENs inactive channels, and handles wallet-only reconnects", async () => {
    const queries: string[] = [];
    state.queryImpl = async (_client, sql) => {
      queries.push(sql);
      return { rows: [] };
    };

    const walletEvents: string[] = [];
    const chatEvents: string[] = [];

    const releaseWallet = listenOnSharedPgConnection("fazer_wallet_events", (p) => walletEvents.push(p));
    await flush();
    const client1 = state.createdClients[0]!;

    const releaseChat1 = listenOnSharedPgConnection("fazer_chat_events", (p) => chatEvents.push(p));
    const releaseChat2 = listenOnSharedPgConnection("fazer_chat_events", (p) => chatEvents.push(p));
    await flush();

    expect(getSharedPgListenSnapshot().channelCount).toBe(2);
    expect(getSharedPgListenSnapshot().subscriberCount).toBe(3);
    expect(queries).toContain("LISTEN fazer_wallet_events");
    expect(queries).toContain("LISTEN fazer_chat_events");

    // Releasing one chat subscriber (plus duplicate release) keeps chat active.
    releaseChat1();
    releaseChat1();
    await flush();
    expect(getSharedPgListenSnapshot().channelCount).toBe(2);
    expect(getSharedPgListenSnapshot().subscriberCount).toBe(2);
    expect(queries).not.toContain("UNLISTEN fazer_chat_events");

    // Releasing the last chat subscriber removes chat and UNLISTENs while wallet stays active.
    releaseChat2();
    await flush();
    expect(getSharedPgListenSnapshot().channelCount).toBe(1);
    expect(getSharedPgListenSnapshot().subscriberCount).toBe(1);
    expect(queries).toContain("UNLISTEN fazer_chat_events");

    // Wallet delivery still works after chat leaves.
    client1.emit("notification", { channel: "fazer_wallet_events", payload: "lock-ok" });
    client1.emit("notification", { channel: "fazer_chat_events", payload: "should-ignore" });
    expect(walletEvents).toEqual(["lock-ok"]);
    expect(chatEvents).toEqual([]);

    // Simulate a wallet-only reconnect: chat must NOT be re-listened.
    vi.useFakeTimers();
    queries.length = 0;
    client1.emit("error", new Error("connection reset"));
    await vi.advanceTimersByTimeAsync(5_000);
    await Promise.resolve();
    await Promise.resolve();

    expect(state.createdClients).toHaveLength(2);
    expect(queries).toEqual(["LISTEN fazer_wallet_events"]);

    // Rejoining chat subscribes again on the active client.
    const releaseChat3 = listenOnSharedPgConnection("fazer_chat_events", (p) => chatEvents.push(p));
    await Promise.resolve();
    await Promise.resolve();
    expect(queries).toContain("LISTEN fazer_chat_events");
    state.createdClients[1]!.emit("notification", { channel: "fazer_chat_events", payload: "rejoined" });
    expect(chatEvents).toEqual(["rejoined"]);

    releaseChat3();
    releaseWallet();
  });

  it("issue #88: reconciles unsubscribe and resubscribe during pending LISTEN/UNLISTEN", async () => {
    const ops: string[] = [];
    const gates: Array<{ sql: string; resolve: () => void }> = [];
    state.queryImpl = (client, sql) => {
      ops.push(sql);
      if (sql === "LISTEN fazer_chat_events" || sql === "UNLISTEN fazer_chat_events") {
        return new Promise((resolve) => {
          gates.push({ sql, resolve: () => resolve({ rows: [] }) });
        });
      }
      return Promise.resolve({ rows: [] });
    };

    const releaseWallet = listenOnSharedPgConnection("fazer_wallet_events", () => {});
    await flush();

    // Start LISTEN for chat, then unsubscribe while it is still pending.
    const releaseChat1 = listenOnSharedPgConnection("fazer_chat_events", () => {});
    expect(gates).toHaveLength(1);
    expect(gates[0]!.sql).toBe("LISTEN fazer_chat_events");
    releaseChat1();

    // Finish pending LISTEN -> must immediately reconcile with UNLISTEN.
    gates.shift()!.resolve();
    await flush();
    expect(gates).toHaveLength(1);
    expect(gates[0]!.sql).toBe("UNLISTEN fazer_chat_events");

    // Resubscribe while UNLISTEN is still pending -> must immediately reconcile with LISTEN.
    const releaseChat2 = listenOnSharedPgConnection("fazer_chat_events", () => {});
    gates.shift()!.resolve();
    await flush();
    expect(gates).toHaveLength(1);
    expect(gates[0]!.sql).toBe("LISTEN fazer_chat_events");

    gates.shift()!.resolve();
    await flush();
    expect(ops).toEqual([
      "LISTEN fazer_wallet_events",
      "LISTEN fazer_chat_events",
      "UNLISTEN fazer_chat_events",
      "LISTEN fazer_chat_events",
    ]);

    releaseChat2();
    releaseWallet();
  });

  it("issue #89: delivers notifications from the current pending client while a second initial LISTEN is in flight", async () => {
    let resolveChatListen!: () => void;
    state.queryImpl = (_client, sql) => {
      if (sql === "LISTEN fazer_chat_events") {
        return new Promise((resolve) => {
          resolveChatListen = () => resolve({ rows: [] });
        });
      }
      return Promise.resolve({ rows: [] });
    };

    const walletEvents: string[] = [];
    const chatEvents: string[] = [];
    const releaseWallet = listenOnSharedPgConnection("fazer_wallet_events", (p) => walletEvents.push(p));
    const releaseChat = listenOnSharedPgConnection("fazer_chat_events", (p) => chatEvents.push(p));

    // Wait for connect() and wallet LISTEN to finish while chat LISTEN is still pending.
    await flush();
    const pendingClient = state.createdClients[0]!;
    expect(getSharedPgListenSnapshot().connecting).toBe(true);
    expect(getSharedPgListenSnapshot().connected).toBe(false);

    // Emit wallet notification during setup -> must be delivered exactly once.
    pendingClient.emit("notification", { channel: "fazer_wallet_events", payload: "lock-during-setup" });
    expect(walletEvents).toEqual(["lock-during-setup"]);

    // Released channel notification must still be ignored even on the current pending client.
    releaseChat();
    pendingClient.emit("notification", { channel: "fazer_chat_events", payload: "released-during-setup" });
    expect(chatEvents).toEqual([]);

    // Finish chat LISTEN and confirm wallet remains connected without re-delivering.
    resolveChatListen();
    await flush();
    expect(getSharedPgListenSnapshot().connected).toBe(true);
    expect(walletEvents).toEqual(["lock-during-setup"]);

    // Release wallet and emit on the stale client -> must be rejected.
    releaseWallet();
    pendingClient.emit("notification", { channel: "fazer_wallet_events", payload: "after-release" });
    expect(walletEvents).toEqual(["lock-during-setup"]);
  });

  it("ensures wallet-events publish() never opens a PG LISTEN connection", () => {
    const src = readFileSync(path.resolve(__dirname, "wallet-events.ts"), "utf8");
    const publishBlock = src.slice(src.indexOf("async function publish("), src.indexOf("export function emitWalletBalanceEvent("));
    expect(publishBlock).not.toContain("ensurePgListener");
    expect(publishBlock).not.toContain("retainPgListener");
    expect(publishBlock).not.toContain("listenOnSharedPgConnection");
  });
});
