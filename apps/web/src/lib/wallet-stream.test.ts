import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetSseLimitsForTests } from "./sse-limits";
import { emitWalletBalanceEvent, emitWalletLockEvent } from "./wallet-events";
import {
  getWalletBalanceSnapshot,
  isWalletBalanceSnapshotFresh,
  setWalletBalanceSnapshot,
  clearWalletBalanceCacheForTests,
  WALLET_SNAPSHOT_TTL_MS,
} from "./wallet-balance-cache";

const readChainBalancesMock = vi.hoisted(() => vi.fn());
const readUsdcBalanceMock = vi.hoisted(() => vi.fn());
const listUserCircleWalletsMock = vi.hoisted(() => vi.fn());

vi.mock("next/server", () => ({
  connection: async () => {},
}));

vi.mock("@/db/client", () => ({
  db: () => ({}),
}));

vi.mock("@/lib/cctp", () => ({
  cctpChainListForMode: () => [
    { id: "ethereum", isSolana: false },
    { id: "base", isSolana: false },
    { id: "solana", isSolana: true },
  ],
  circleBlockchainForCctp: (id: string) => id.toUpperCase(),
  readChainBalances: readChainBalancesMock,
  readChainBalancesCached: readChainBalancesMock,
}));

vi.mock("@/lib/chain", () => ({
  circleBlockchainForMode: () => "ARC-TESTNET",
}));

vi.mock("@/lib/circle", () => ({
  circleWalletProvider: {},
  ensureCircleChainWallet: async () => null,
  listUserCircleWallets: listUserCircleWalletsMock,
}));

vi.mock("@/lib/network-mode", () => ({
  networkModeFromRequest: () => "testnet",
}));

vi.mock("@/lib/notifications", () => ({
  countUnreadNotifications: async () => 0,
}));

vi.mock("@/lib/services", () => ({
  usdcReader: () => ({}),
}));

vi.mock("@/lib/app-lock", () => ({
  requireAppLockReadAccess: async () => null,
}));

vi.mock("@/lib/rate-limit", () => ({
  limitRequest: async () => null,
  rateLimited: () => new Response(null, { status: 429 }),
}));

vi.mock("@/lib/session", () => ({
  requireUser: async () => ({ id: "user-stream-test" }),
}));

vi.mock("@/lib/wallets", () => ({
  ensureWallet: async () => ({ address: "0xabc0000000000000000000000000000000000001" }),
  LegacyScaWalletError: class LegacyScaWalletError extends Error {},
  readUsdcBalance: readUsdcBalanceMock,
}));

vi.mock("@/lib/base-balances", () => ({
  readBasePortfolioBalances: vi.fn(),
}));

vi.mock("@/lib/tokenized-stock-feed", () => ({
  getCachedEthUsdPrice: vi.fn(async () => 2500),
}));

/** Starts reading an SSE response in the background; inspect accumulated output any time. */
function collectStream(res: Response): { text: () => string; done: () => boolean; close: () => Promise<void> } {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let out = "";
  let finished = false;
  void (async () => {
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        out += decoder.decode(value, { stream: true });
      }
    } catch {
      // Cancelled mid-read; whatever was collected so far is enough for assertions.
    } finally {
      finished = true;
    }
  })();
  return {
    text: () => out,
    done: () => finished,
    close: async () => {
      await reader.cancel().catch(() => {});
    },
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

describe("wallet balance snapshot cache", () => {
  beforeEach(() => clearWalletBalanceCacheForTests());
  afterEach(() => clearWalletBalanceCacheForTests());

  it("round-trips snapshots per user and mode", () => {
    expect(getWalletBalanceSnapshot("u1", "testnet")).toBeNull();
    setWalletBalanceSnapshot("u1", "testnet", { balance: "12.5", multichain: { ethereum: { usdc: 1, gas: 2 } } });
    const hit = getWalletBalanceSnapshot("u1", "testnet");
    expect(hit?.balance).toBe("12.5");
    expect(hit?.multichain.ethereum).toEqual({ usdc: 1, gas: 2 });
    expect(getWalletBalanceSnapshot("u1", "mainnet")).toBeNull();
    expect(getWalletBalanceSnapshot("u2", "testnet")).toBeNull();
  });

  it("treats snapshots inside the TTL as fresh and older ones as stale", () => {
    setWalletBalanceSnapshot("u1", "testnet", { balance: "1", multichain: {} });
    const hit = getWalletBalanceSnapshot("u1", "testnet")!;
    expect(isWalletBalanceSnapshotFresh(hit, hit.updatedAt + WALLET_SNAPSHOT_TTL_MS - 1)).toBe(true);
    expect(isWalletBalanceSnapshotFresh(hit, hit.updatedAt + WALLET_SNAPSHOT_TTL_MS + 1)).toBe(false);
  });
});

describe("GET /api/wallet/stream cache-first behavior", () => {
  beforeEach(() => {
    clearWalletBalanceCacheForTests();
    resetSseLimitsForTests();
    readChainBalancesMock.mockReset();
    readUsdcBalanceMock.mockReset();
    listUserCircleWalletsMock.mockReset();
    readChainBalancesMock.mockResolvedValue({ usdc: 3, gas: 1 });
    readUsdcBalanceMock.mockResolvedValue("42.0");
    listUserCircleWalletsMock.mockResolvedValue({});
  });

  afterEach(() => {
    clearWalletBalanceCacheForTests();
  });

  async function connect(): Promise<Response> {
    const { GET } = await import("@/app/api/wallet/stream/route");
    return GET(new Request("https://fazer.test/api/wallet/stream"));
  }

  it("runs the full fan-out on cold start and seeds the cache", async () => {
    const res = await connect();
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const stream = collectStream(res);
    await sleep(200);
    const body = stream.text();
    expect(body).toContain("event: balance");
    expect(body).toContain("event: multichain");
    expect(readUsdcBalanceMock).toHaveBeenCalled();
    // One read per EVM chain in the mode list; the Solana entry has no wallet yet, so it
    // short-circuits to zero without an RPC call.
    expect(readChainBalancesMock).toHaveBeenCalledTimes(2);
    expect(getWalletBalanceSnapshot("user-stream-test", "testnet")?.balance).toBe("42.0");
    await stream.close();
  });

  it("serves a cached snapshot with zero RPC fan-out on rotation connects", async () => {
    setWalletBalanceSnapshot("user-stream-test", "testnet", {
      balance: "9.5",
      multichain: { ethereum: { usdc: 2, gas: 1 } },
    });
    const res = await connect();
    const stream = collectStream(res);
    await sleep(150);
    const body = stream.text();
    expect(body).toContain("event: balance");
    expect(body).toContain("9.5");
    expect(body).toContain("event: multichain");
    expect(readUsdcBalanceMock).not.toHaveBeenCalled();
    expect(readChainBalancesMock).not.toHaveBeenCalled();
    await stream.close();
  });

  it("revalidates with one fan-out when the cached snapshot is stale", async () => {
    setWalletBalanceSnapshot("user-stream-test", "testnet", {
      balance: "9.5",
      multichain: { ethereum: { usdc: 2, gas: 1 } },
    });
    // Age the snapshot beyond the TTL.
    const hit = getWalletBalanceSnapshot("user-stream-test", "testnet")!;
    hit.updatedAt = Date.now() - WALLET_SNAPSHOT_TTL_MS - 1;
    const res = await connect();
    const stream = collectStream(res);
    await sleep(300);
    const body = stream.text();
    // The stale snapshot is served immediately for fast paint...
    expect(body).toContain("9.5");
    // ...then exactly one revalidation fan-out runs in the background.
    expect(readUsdcBalanceMock).toHaveBeenCalledTimes(1);
    expect(readChainBalancesMock).toHaveBeenCalledTimes(2);
    await stream.close();
  });

  it("revalidates on a real balance event even when the cache is fresh", async () => {
    setWalletBalanceSnapshot("user-stream-test", "testnet", {
      balance: "9.5",
      multichain: { ethereum: { usdc: 2, gas: 1 } },
    });
    const res = await connect();
    const stream = collectStream(res);
    await sleep(120);
    expect(readChainBalancesMock).not.toHaveBeenCalled();
    readUsdcBalanceMock.mockResolvedValue("10.0");
    emitWalletBalanceEvent("user-stream-test");
    await sleep(300);
    const body = stream.text();
    expect(readUsdcBalanceMock).toHaveBeenCalled();
    expect(readChainBalancesMock).toHaveBeenCalledTimes(2);
    expect(readChainBalancesMock).toHaveBeenCalledWith(
      "ethereum",
      expect.any(String),
      "testnet",
      expect.objectContaining({ userId: "user-stream-test", fresh: true }),
    );
    expect(body).toContain("10.0");
    await stream.close();
  });

  it("drops the cached snapshot on a balance event so rotation can never replay it", async () => {
    // Regression test for the deposit revert race: a stream rotating onto an instance whose
    // cached snapshot predates the deposit used to replay the stale balance as "fresh",
    // overwriting the newer one on screen. The event must invalidate the cache everywhere.
    setWalletBalanceSnapshot("user-stream-test", "testnet", {
      balance: "9.5",
      multichain: { ethereum: { usdc: 2, gas: 1 } },
    });
    expect(getWalletBalanceSnapshot("user-stream-test", "testnet")).not.toBeNull();
    emitWalletBalanceEvent("user-stream-test");
    await sleep(20);
    expect(getWalletBalanceSnapshot("user-stream-test", "testnet")).toBeNull();
  });

  it("closes the stream the moment an App Lock event fires and enqueues nothing after", async () => {
    const res = await connect();
    const stream = collectStream(res);
    await sleep(200);
    expect(stream.done()).toBe(false);
    await emitWalletLockEvent("user-stream-test");
    await sleep(150);
    expect(stream.done()).toBe(true);
    const bodyAtLock = stream.text();
    // A balance event after the lock must not reach this closed stream.
    readUsdcBalanceMock.mockResolvedValue("99.0");
    await emitWalletBalanceEvent("user-stream-test");
    await sleep(250);
    expect(stream.text()).toBe(bodyAtLock);
    expect(stream.text()).not.toContain("99.0");
  });

  it("stamps balanceReadAt on live balance pushes", async () => {
    const before = Date.now();
    const res = await connect();
    const stream = collectStream(res);
    await sleep(200);
    const body = stream.text();
    const match = body.match(/event: balance\ndata: (.*)\n/);
    expect(match).toBeTruthy();
    const payload = JSON.parse(match![1]) as { wallet: { balanceReadAt?: number } };
    expect(typeof payload.wallet.balanceReadAt).toBe("number");
    expect(payload.wallet.balanceReadAt!).toBeGreaterThanOrEqual(before - 1000);
    await stream.close();
  });

  it("replays the snapshot balanceReadAt on cache-first connects", async () => {
    setWalletBalanceSnapshot("user-stream-test", "testnet", {
      balance: "9.5",
      balanceReadAt: 1733000000000,
      multichain: { ethereum: { usdc: 2, gas: 1 } },
    });
    const res = await connect();
    const stream = collectStream(res);
    await sleep(150);
    expect(stream.text()).toContain("1733000000000");
    await stream.close();
  });

  it("skips the trailing confirm when the first read already reflects the event", async () => {
    setWalletBalanceSnapshot("user-stream-test", "testnet", {
      balance: "9.5",
      multichain: { ethereum: { usdc: 2, gas: 1 } },
    });
    const res = await connect();
    const stream = collectStream(res);
    await sleep(120);
    expect(readUsdcBalanceMock).not.toHaveBeenCalled();
    emitWalletBalanceEvent("user-stream-test");
    await sleep(250);
    expect(readUsdcBalanceMock.mock.calls.length).toBe(1);
    // The event is already reflected (9.5 -> 42.0), so the 4s trailing read never fires.
    await sleep(4_200);
    expect(readUsdcBalanceMock.mock.calls.length).toBe(1);
    await stream.close();
  });

  it("runs a trailing confirm read when the first read does not reflect the event", async () => {
    setWalletBalanceSnapshot("user-stream-test", "testnet", {
      balance: "42.0",
      multichain: { ethereum: { usdc: 2, gas: 1 } },
    });
    const res = await connect();
    const stream = collectStream(res);
    await sleep(120);
    expect(readUsdcBalanceMock).not.toHaveBeenCalled();
    emitWalletBalanceEvent("user-stream-test");
    await sleep(250);
    expect(readUsdcBalanceMock.mock.calls.length).toBe(1);
    // Balance unchanged (42.0 -> 42.0): the trailing confirm read heals RPC propagation lag.
    await sleep(4_200);
    expect(readUsdcBalanceMock.mock.calls.length).toBe(2);
    await stream.close();
  });

  it("returns 200 and still emits healthy multi-chain balances when ARC-TESTNET RPC rejects", async () => {
    readUsdcBalanceMock.mockRejectedValue(new Error("ARC-TESTNET RPC fast failure"));
    readChainBalancesMock.mockImplementation(async (chainId: string) => {
      if (chainId === "base") return { usdc: 25.5, gas: 0.05 };
      return { usdc: 10, gas: 0.1 };
    });

    const res = await connect();
    expect(res.status).toBe(200);
    const stream = collectStream(res);
    await sleep(200);
    const body = stream.text();
    expect(body).toContain("event: multichain");
    expect(body).toContain('"base":{"usdc":25.5,"gas":0.05}');
    expect(body).toContain('"ethereum":{"usdc":10,"gas":0.1}');
    await stream.close();
  });

  it("omits a chain whose cold-start read fails instead of writing a false zero", async () => {
    // Regression test for the zero-poisoning bug: a transient RPC failure on first connect
    // used to persist { usdc: 0 } into the snapshot cache, and every cache-first connect
    // replayed that zero for minutes - the screen dropped to $0.00 on a healthy chain.
    readChainBalancesMock.mockImplementation(async (chainId: string) => {
      if (chainId === "base") throw new Error("BASE-SEPOLIA RPC timeout");
      return { usdc: 10, gas: 0.1 };
    });
    const res = await connect();
    const stream = collectStream(res);
    await sleep(250);
    const body = stream.text();
    expect(body).toContain("event: multichain");
    const match = body.match(/event: multichain\ndata: (.*)\n/);
    expect(match).toBeTruthy();
    const payload = JSON.parse(match![1]) as { balances: Record<string, { usdc: number }> };
    expect(payload.balances.ethereum).toEqual({ usdc: 10, gas: 0.1 });
    // The failed chain is absent entirely - never a fabricated zero.
    expect("base" in payload.balances).toBe(false);
    // The persisted snapshot must not carry the false zero either.
    const snapshot = getWalletBalanceSnapshot("user-stream-test", "testnet");
    expect(snapshot).not.toBeNull();
    expect("base" in (snapshot?.multichain ?? {})).toBe(false);
    await stream.close();
  });

  it("carries the last-known snapshot value forward when a chain revalidation fails", async () => {
    setWalletBalanceSnapshot("user-stream-test", "testnet", {
      balance: "9.5",
      multichain: { ethereum: { usdc: 2, gas: 1 }, base: { usdc: 25.5, gas: 0.05 } },
    });
    const hit = getWalletBalanceSnapshot("user-stream-test", "testnet")!;
    hit.updatedAt = Date.now() - WALLET_SNAPSHOT_TTL_MS - 1;
    readChainBalancesMock.mockImplementation(async (chainId: string) => {
      if (chainId === "base") throw new Error("BASE-SEPOLIA RPC timeout");
      return { usdc: 10, gas: 0.1 };
    });
    const res = await connect();
    const stream = collectStream(res);
    await sleep(300);
    const body = stream.text();
    // The revalidation push must keep the previously known base balance instead of dropping it.
    const matches = [...body.matchAll(/event: multichain\ndata: (.*)\n/g)];
    expect(matches.length).toBeGreaterThan(0);
    const last = JSON.parse(matches[matches.length - 1]![1]) as {
      balances: Record<string, { usdc: number; gas: number }>;
    };
    expect(last.balances.base).toEqual({ usdc: 25.5, gas: 0.05 });
    expect(last.balances.ethereum).toEqual({ usdc: 10, gas: 0.1 });
    await stream.close();
  });

  it("tags balance and multichain payloads with the network mode", async () => {
    const res = await connect();
    const stream = collectStream(res);
    await sleep(200);
    const body = stream.text();
    const balanceMatch = body.match(/event: balance\ndata: (.*)\n/);
    const multichainMatch = body.match(/event: multichain\ndata: (.*)\n/);
    expect(balanceMatch).toBeTruthy();
    expect(multichainMatch).toBeTruthy();
    expect((JSON.parse(balanceMatch![1]) as { networkMode?: string }).networkMode).toBe("testnet");
    expect((JSON.parse(multichainMatch![1]) as { networkMode?: string }).networkMode).toBe("testnet");
    await stream.close();
  });
});

describe("wallet stream bounded fan-out guards", () => {
  const streamSrc = readFileSync(join(__dirname, "..", "app", "api", "wallet", "stream", "route.ts"), "utf8");

  it("bounds every testnet RPC leg and always emits a keyed multichain payload", () => {
    expect(streamSrc).toContain("withTimeoutMs");
    expect(streamSrc).toContain('"primary balance read"');
    expect(streamSrc).toContain("`chain balance ${c.id}`");
    expect(streamSrc).toContain('enqueueBalance("0", solanaAddress, evmChainAddress, 0, true)');
    expect(streamSrc).toContain('arc: { usdc: Number(snapshotArcBalance ?? "0") || 0, gas: 0 }');
  });

  it("mainnet reads the Base portfolio + ETH price instead of Circle chain wallets", () => {
    expect(streamSrc).toContain('mode === "mainnet"');
    expect(streamSrc).toContain("readBasePortfolioBalances");
    expect(streamSrc).toContain("getCachedEthUsdPrice");
    expect(streamSrc).toContain("{ base: { usdc: Number(emittedBalance) || 0, gas: ethNumber } }");
  });
});

describe("use-live-wallet multichain loading can never hang", () => {
  const liveWalletSrc = readFileSync(join(__dirname, "use-live-wallet.ts"), "utf8");

  it("settles isMultiChainLoading on failure, on mainnet, or via a bounded timeout", () => {
    expect(liveWalletSrc).toContain("export const MULTICHAIN_SETTLE_TIMEOUT_MS = 8_000");
    expect(liveWalletSrc).toContain(
      "setTimeout(() => setIsMultiChainLoading(false), MULTICHAIN_SETTLE_TIMEOUT_MS)",
    );
    expect(liveWalletSrc).toContain("effectiveMultiChainLoading");
    expect(liveWalletSrc).toContain('networkMode === "mainnet" || remote.data.wallet === null');
    expect(liveWalletSrc).toContain('remote.status === "failed"');
    expect(liveWalletSrc).toContain("primaryChainIdForMode");
    expect(liveWalletSrc).toContain("useNetworkMode");
  });
});
