import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { isTransientFetchError, isTransientHttpStatus, withSilentRetry } from "./fetch-retry";
import {
  BLOCKSCOUT_SUPPORTED_CHAIN_IDS,
  evmRpcEndpoints,
  getLogsChunked,
  parseAlchemyRpcUrl,
  redactRpcSecrets,
  solanaRpcEndpoints,
  solanaRpcFailover,
} from "./rpc";

const src = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

const ENV_ALL = {
  ALCHEMY_BACKUP_API_KEYS: "alch_key2,alch_key3",
  BLOCKSCOUT_PRO_API_KEYS: "proapi_key1,proapi_key2",
};
const OP_PRIMARY = "https://opt-sepolia.g.alchemy.com/v2/alch_key1";
const OP_ID = 11155420;

describe("evmRpcEndpoints, exact 6-tier failover order", () => {
  it("orders Alchemy 1 -> Blockscout 1 -> Alchemy 2 -> Blockscout 2 -> Alchemy 3 -> official", () => {
    const eps = evmRpcEndpoints({
      chainId: OP_ID,
      alchemySlug: "opt-sepolia",
      primaryUrl: OP_PRIMARY,
      officialUrls: ["https://sepolia.optimism.io"],
      env: ENV_ALL,
    });
    expect(eps.map((e) => e.tier)).toEqual([
      "alchemy-1",
      "blockscout-1",
      "alchemy-2",
      "blockscout-2",
      "alchemy-3",
      "official",
    ]);
    expect(eps.map((e) => e.url)).toEqual([
      OP_PRIMARY,
      `https://api.blockscout.com/${OP_ID}/json-rpc`,
      "https://opt-sepolia.g.alchemy.com/v2/alch_key2",
      `https://api.blockscout.com/${OP_ID}/json-rpc`,
      "https://opt-sepolia.g.alchemy.com/v2/alch_key3",
      "https://sepolia.optimism.io",
    ]);
  });

  it("sends Authorization: Bearer on every Blockscout endpoint, and nowhere else", () => {
    const eps = evmRpcEndpoints({
      chainId: OP_ID,
      primaryUrl: OP_PRIMARY,
      officialUrls: ["https://sepolia.optimism.io"],
      env: ENV_ALL,
    });
    const bs = eps.filter((e) => e.tier.startsWith("blockscout"));
    expect(bs).toHaveLength(2);
    expect(bs[0].headers).toEqual({ authorization: "Bearer proapi_key1" });
    expect(bs[1].headers).toEqual({ authorization: "Bearer proapi_key2" });
    for (const e of eps.filter((e) => !e.tier.startsWith("blockscout"))) {
      expect(e.headers).toBeUndefined();
    }
  });

  it("omits unset tiers gracefully and still lands on the official RPC", () => {
    const eps = evmRpcEndpoints({
      chainId: OP_ID,
      primaryUrl: OP_PRIMARY,
      officialUrls: ["https://sepolia.optimism.io"],
      env: {},
    });
    expect(eps.map((e) => e.tier)).toEqual(["alchemy-1", "official"]);
    expect(eps.map((e) => e.url)).toEqual([OP_PRIMARY, "https://sepolia.optimism.io"]);
  });

  it("keeps a non-Alchemy primary as tier 1 and derives the slug for backups", () => {
    const eps = evmRpcEndpoints({
      chainId: OP_ID,
      alchemySlug: "opt-sepolia",
      primaryUrl: "https://rpc.custom.example",
      officialUrls: ["https://sepolia.optimism.io"],
      env: ENV_ALL,
    });
    expect(eps[0]).toEqual({ url: "https://rpc.custom.example", tier: "primary" });
    expect(eps.map((e) => e.tier)).toEqual([
      "primary",
      "blockscout-1",
      "alchemy-2",
      "blockscout-2",
      "alchemy-3",
      "official",
    ]);
    expect(eps[2].url).toBe("https://opt-sepolia.g.alchemy.com/v2/alch_key2");
  });

  it("derives the Alchemy slug from the configured URL over the static map", () => {
    const eps = evmRpcEndpoints({
      chainId: OP_ID,
      alchemySlug: "wrong-slug",
      primaryUrl: "https://opt-sepolia.g.alchemy.com/v2/alch_key1",
      officialUrls: [],
      env: { ALCHEMY_BACKUP_API_KEYS: "alch_key2" },
    });
    expect(eps[1].url).toBe("https://opt-sepolia.g.alchemy.com/v2/alch_key2");
  });

  it("skips Blockscout for chain IDs outside the supported set", () => {
    const eps = evmRpcEndpoints({
      chainId: 999_999_999,
      alchemySlug: "opt-sepolia",
      primaryUrl: OP_PRIMARY,
      officialUrls: ["https://sepolia.optimism.io"],
      env: ENV_ALL,
    });
    expect(eps.some((e) => e.tier.startsWith("blockscout"))).toBe(false);
  });

  it("covers every configured Fazer chain in the Blockscout set", () => {
    for (const id of [5042002, 84532, 421614, 11155420, 43113, 80002, 1301, 10143, 11155111]) {
      expect(BLOCKSCOUT_SUPPORTED_CHAIN_IDS.has(id)).toBe(true);
    }
  });
});

describe("solanaRpcEndpoints, 4-tier failover order", () => {
  it("orders Alchemy 1 -> Alchemy 2 -> Alchemy 3 -> api.devnet.solana.com", () => {
    const eps = solanaRpcEndpoints({
      primaryUrl: "https://solana-devnet.g.alchemy.com/v2/alch_key1",
      env: ENV_ALL,
    });
    expect(eps.map((e) => e.url)).toEqual([
      "https://solana-devnet.g.alchemy.com/v2/alch_key1",
      "https://solana-devnet.g.alchemy.com/v2/alch_key2",
      "https://solana-devnet.g.alchemy.com/v2/alch_key3",
      "https://api.devnet.solana.com",
      "https://solana-devnet.api.onfinality.io/public",
    ]);
    expect(eps.map((e) => e.tier)).toEqual(["alchemy-1", "alchemy-2", "alchemy-3", "official", "official"]);
  });

  it("falls back to >= 2 public endpoints when nothing is configured", () => {
    const eps = solanaRpcEndpoints({ env: {} });
    expect(eps.map((e) => e.url)).toEqual([
      "https://api.devnet.solana.com",
      "https://solana-devnet.api.onfinality.io/public",
    ]);
  });
});

describe("solanaRpcFailover", () => {
  const req = (url: string) => new Response("{}", { status: 200, statusText: url });

  it("replays the call down the endpoint list on 429 then returns the first success", async () => {
    const calls: string[] = [];
    const fetchFn = vi.fn(async (url: Parameters<typeof fetch>[0]) => {
      calls.push(String(url));
      return String(url).includes("key1") ? new Response("rate limited", { status: 429 }) : req("ok");
    }) as unknown as typeof fetch;
    const failoverFetch = solanaRpcFailover(
      [
        { url: "https://a.example/v2/key1", tier: "alchemy-1" },
        { url: "https://a.example/v2/key2", tier: "alchemy-2" },
      ],
      100,
      fetchFn,
    );
    const res = await failoverFetch("https://a.example/v2/key1", { method: "POST" });
    expect(res.status).toBe(200);
    expect(calls).toEqual(["https://a.example/v2/key1", "https://a.example/v2/key2"]);
  });

  it("fails over on thrown network errors and 5xx, but not on 4xx", async () => {
    const calls: string[] = [];
    const fetchFn = vi.fn(async (url: Parameters<typeof fetch>[0]) => {
      calls.push(String(url));
      if (calls.length === 1) throw new TypeError("fetch failed");
      return new Response("bad request", { status: 400 });
    }) as unknown as typeof fetch;
    const failoverFetch = solanaRpcFailover(
      [
        { url: "https://a.example", tier: "primary" },
        { url: "https://b.example", tier: "official" },
      ],
      100,
      fetchFn,
    );
    const res = await failoverFetch("https://a.example", {});
    expect(res.status).toBe(400);
    expect(calls).toEqual(["https://a.example", "https://b.example"]);
  });
});

describe("parseAlchemyRpcUrl / redactRpcSecrets", () => {
  it("parses slug + key and rejects non-Alchemy URLs", () => {
    expect(parseAlchemyRpcUrl(OP_PRIMARY)).toEqual({ slug: "opt-sepolia", key: "alch_key1" });
    expect(parseAlchemyRpcUrl("https://sepolia.optimism.io")).toBeNull();
    expect(parseAlchemyRpcUrl(undefined)).toBeNull();
  });

  it("redacts Alchemy /v2 keys, bare alch_/proapi_ keys, and leaves the rest", () => {
    expect(redactRpcSecrets(`HTTP request failed: ${OP_PRIMARY}`)).toBe(
      "HTTP request failed: https://opt-sepolia.g.alchemy.com/v2/[redacted]",
    );
    expect(redactRpcSecrets("Bearer proapi_ABCDEFG123 rejected")).toBe("Bearer [redacted-api-key] rejected");
  });
});

describe("withSilentRetry, one silent retry then surface", () => {
  const instant = () => Promise.resolve();

  it("retries once on a transient response status, then returns whatever comes back", async () => {
    const fn = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(new Response("x", { status: 503 }))
      .mockResolvedValueOnce(new Response("ok", { status: 200 }));
    const res = await withSilentRetry(fn, { isRetryableValue: (r) => isTransientHttpStatus(r.status), sleep: instant });
    expect(res.status).toBe(200);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("retries a thrown TypeError once, never retries non-transient errors", async () => {
    const fn = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(withSilentRetry(fn, { sleep: instant })).rejects.toThrow("Failed to fetch");
    expect(fn).toHaveBeenCalledTimes(2);

    const fn2 = vi.fn().mockRejectedValue(Object.assign(new Error("nope"), { status: 400 }));
    await expect(withSilentRetry(fn2, { sleep: instant })).rejects.toThrow("nope");
    expect(fn2).toHaveBeenCalledTimes(1);
  });

  it("classifies transient errors and statuses", () => {
    expect(isTransientFetchError(new TypeError("Failed to fetch"))).toBe(true);
    expect(isTransientFetchError(Object.assign(new Error("x"), { status: 503 }))).toBe(true);
    expect(isTransientFetchError(Object.assign(new Error("x"), { status: 0 }))).toBe(true);
    expect(isTransientFetchError(new Error("400 bad"))).toBe(false);
    expect([502, 503, 504].every(isTransientHttpStatus)).toBe(true);
    expect([200, 400, 409, 429, 500].every((s) => !isTransientHttpStatus(s))).toBe(true);
  });
});

describe("getLogsChunked", () => {
  /** A fetchLogs that fails exactly like a provider's eth_getLogs cap when the span exceeds `cap`. */
  const capped = (cap: bigint, fail: (span: bigint) => Error) => {
    const calls: { from: bigint; to: bigint }[] = [];
    const fn = async (from: bigint, to: bigint) => {
      calls.push({ from, to });
      if (to - from + 1n > cap) throw fail(to - from + 1n);
      return [[from, to] as const]; // one marker per leaf call, so callers can check order + coverage
    };
    return { fn, calls };
  };

  it("returns a healthy range in a single call", async () => {
    const { fn, calls } = capped(500n, () => new Error("range"));
    const out = await getLogsChunked(fn, 100n, 599n);
    expect(calls).toEqual([{ from: 100n, to: 599n }]);
    expect(out).toEqual([[100n, 599n]]);
  });

  it("halves ranges a provider's cap rejects until every leaf fits (Alchemy free tier: 10 blocks)", async () => {
    // Exact Alchemy free-tier message from production.
    const { fn, calls } = capped(10n, (span) => new Error(`Under the Free tier plan, you can make eth_getLogs requests with up to a 10 block range. Span: ${span}`));
    const out = await getLogsChunked(fn, 100n, 599n);
    // Every successful leaf fits the cap, and the leaves partition [100, 599] exactly, in order.
    const leaves = out as readonly (readonly [bigint, bigint])[];
    for (const [from, to] of leaves) expect(to - from + 1n).toBeLessThanOrEqual(10n);
    expect(leaves[0][0]).toBe(100n);
    expect(leaves.at(-1)![1]).toBe(599n);
    for (let i = 1; i < leaves.length; i++) expect(leaves[i][0]).toBe(leaves[i - 1][1] + 1n);
    // Failed parent calls precede their two halves.
    expect(calls.length).toBeGreaterThan(leaves.length);
  });

  it("halves even when the thrown error is a network flake, not a range error", async () => {
    // viem's fallback transport surfaces the LAST tier's error: a big range that keyed providers
    // reject lands on the flaky public RPC and fails as `fetch failed` - halving still converges.
    const { fn } = capped(10n, () => new TypeError("fetch failed"));
    const out = (await getLogsChunked(fn, 1n, 40n)) as readonly (readonly [bigint, bigint])[];
    expect(out[0][0]).toBe(1n);
    expect(out.at(-1)![1]).toBe(40n);
  });

  it("rethrows once a span reaches the per-provider floor", async () => {
    const { fn } = capped(5n, () => new Error("range"));
    await expect(getLogsChunked(fn, 1n, 40n)).rejects.toThrow("range");
  });
});

const ARC_ID = 5042002;
const ARC_PAID = "https://arc-testnet.g.alchemy.com/v2/alch_paidkey";
const ARC_FREE = "https://arc-testnet.g.alchemy.com/v2/alch_freekey";
const ARC_PUBLIC = "https://rpc.blockdaemon.testnet.arc.network";

describe("evmRpcEndpoints, paid tier leads and demotes the free primary", () => {
  it("puts paidUrl first, the free primary second, backups and the official RPC after", () => {
    const eps = evmRpcEndpoints({
      chainId: ARC_ID,
      alchemySlug: "arc-testnet",
      paidUrl: ARC_PAID,
      primaryUrl: ARC_FREE,
      officialUrls: [ARC_PUBLIC],
      env: ENV_ALL,
    });
    expect(eps[0].url).toBe(ARC_PAID);
    expect(eps[1].url).toBe(ARC_FREE);
    expect(eps.map((e) => e.tier)).toEqual([
      "alchemy-1",
      "alchemy-1",
      "blockscout-1",
      "alchemy-2",
      "blockscout-2",
      "alchemy-3",
      "official",
    ]);
    expect(eps.at(-1)?.url).toBe(ARC_PUBLIC);
  });

  it("keeps today's exact order when no paid URL is configured", () => {
    const eps = evmRpcEndpoints({
      chainId: ARC_ID,
      alchemySlug: "arc-testnet",
      primaryUrl: ARC_FREE,
      officialUrls: [ARC_PUBLIC],
      env: ENV_ALL,
    });
    expect(eps.map((e) => e.url)).toEqual([
      ARC_FREE,
      `https://api.blockscout.com/${ARC_ID}/json-rpc`,
      "https://arc-testnet.g.alchemy.com/v2/alch_key2",
      `https://api.blockscout.com/${ARC_ID}/json-rpc`,
      "https://arc-testnet.g.alchemy.com/v2/alch_key3",
      ARC_PUBLIC,
    ]);
  });

  it("dedupes a paid URL that equals the free one and a paid slug feeds backup URLs", () => {
    const same = evmRpcEndpoints({
      chainId: ARC_ID,
      paidUrl: ARC_PAID,
      primaryUrl: ARC_PAID,
      officialUrls: [],
      env: {},
    });
    expect(same).toEqual([{ url: ARC_PAID, tier: "alchemy-1" }]);
    const eps = evmRpcEndpoints({
      chainId: ARC_ID,
      paidUrl: ARC_PAID,
      officialUrls: [],
      env: { ALCHEMY_BACKUP_API_KEYS: "alch_key2" },
    });
    expect(eps.map((e) => e.url)).toEqual([ARC_PAID, "https://arc-testnet.g.alchemy.com/v2/alch_key2"]);
  });

  it("arcRpcEndpoints reads the paid env as tier 1 and ARC_RPC_URL as the demoted fallback", async () => {
    const { arcRpcEndpoints } = await import("./chain");
    const eps = arcRpcEndpoints({
      env: { ARC_PAID_RPC_URL: ARC_PAID, ARC_RPC_URL: ARC_FREE, ...ENV_ALL },
    });
    expect(eps[0].url).toBe(ARC_PAID);
    expect(eps[1].url).toBe(ARC_FREE);
    expect(eps.at(-1)?.tier).toBe("official");
    const free = arcRpcEndpoints({ env: { ARC_RPC_URL: ARC_FREE } });
    expect(free[0].url).toBe(ARC_FREE);
  });

  it("arcMainnetRpcUrl is optional and reads ARC_MAINNET_RPC_URL", async () => {
    const { arcMainnetRpcUrl } = await import("./chain");
    expect(arcMainnetRpcUrl({})).toBeUndefined();
    expect(arcMainnetRpcUrl({ ARC_MAINNET_RPC_URL: " https://arc-mainnet.g.alchemy.com/v2/alch_key " })).toBe(
      "https://arc-mainnet.g.alchemy.com/v2/alch_key",
    );
  });
});

describe("wiring", () => {
  it("every EVM transport factory routes through the shared endpoint plan", () => {
    const cctp = src("src/lib/cctp.ts");
    const chain = src("src/lib/chain.ts");
    expect(cctp).toContain("evmRpcEndpoints");
    expect(cctp).toContain("evmFallbackTransport");
    expect(chain).toContain("evmRpcEndpoints");
    // The paid Alchemy envs lead Arc's plan; mainnet's is reserved for when its config ships.
    expect(cctp).toContain("ARC_PAID_RPC_URL");
    expect(chain).toContain("ARC_PAID_RPC_URL");
    expect(chain).toContain("ARC_MAINNET_RPC_URL");
    expect(src("src/lib/env.ts")).toContain("ARC_PAID_RPC_URL");
    expect(src("src/lib/env.ts")).toContain("ARC_MAINNET_RPC_URL");
    const solana = src("src/lib/solana-cctp.ts");
    expect(solana).toContain("fetch: solanaRpcFailover");
    expect(solana).not.toContain("fetchMiddleware:");
  });

  it("escrow event scans chunk eth_getLogs and bound each cron pass", () => {
    const services = src("src/lib/services.ts");
    expect(services).toContain("getLogsChunked");
    const indexer = src("src/lib/indexer.ts");
    // Per-call range capped well under provider limits, per-pass work bounded, cursor saves per range.
    expect(indexer).toContain("maxRange ?? 500n");
    expect(indexer).toContain("maxRangesPerPass ?? 8");
  });

  it("the burn call silently retries transient failures with the same idempotencyKey", () => {
    const ctx = src("src/lib/bridge-context.tsx");
    expect(ctx).toContain("withSilentRetry");
    expect(ctx).toContain("idempotencyKey");
  });

  it("health pings the pooler and a daily Vercel cron keeps it alive", () => {
    expect(src("src/app/api/health/route.ts")).toContain("select 1");
    const vercel = src("vercel.json");
    expect(vercel).toContain('"/api/health"');
    // Hobby rejects any schedule that fires more than once a day at deploy validation.
    expect(vercel).not.toMatch(/"schedule":\s*"\*\//);
  });

  it("log scrubbing masks Alchemy and Blockscout keys", () => {
    const log = src("src/lib/log.ts");
    expect(log).toContain("ALCHEMY_KEY_IN_URL");
    expect(log).toContain("RPC_API_KEY");
  });

  it("guarantees >= 2 distinct RPC endpoints for every supported chain even with empty env", async () => {
    const { CCTP_CHAIN_LIST, rpcEndpointsFor } = await import("./cctp");
    const { solanaRpcEndpoints } = await import("./rpc");
    for (const chain of CCTP_CHAIN_LIST) {
      const eps = chain.isSolana ? solanaRpcEndpoints({ env: {} }) : rpcEndpointsFor(chain.id, {});
      const uniqueUrls = new Set(eps.map((e) => e.url));
      expect(uniqueUrls.size, `${chain.id} must have >= 2 distinct RPCs`).toBeGreaterThanOrEqual(2);
    }
  });

  it("rpcFailoverFetch fails over immediately on 429/timeout and deprioritizes unhealthy primary", async () => {
    const { rpcFailoverFetch, resetRpcHealthForTest } = await import("./rpc");
    resetRpcHealthForTest();
    const endpoints = [
      { url: "https://primary.rpc.example", tier: "primary" as const },
      { url: "https://fallback.rpc.example", tier: "official" as const },
    ];
    const hitOrder: string[] = [];
    const fakeFetch = (async (input: string | URL | Request) => {
      const url = String(input);
      hitOrder.push(url);
      if (url === endpoints[0].url) {
        return new Response("rate limited", { status: 429 });
      }
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x1" }), { status: 200 });
    }) as typeof fetch;

    const failover = rpcFailoverFetch(endpoints, 2_000, fakeFetch);
    // One 429 trips the circuit breaker; the very next call starts on the healthy fallback.
    const r1 = await failover("https://ignored", { method: "POST" });
    expect(r1.status).toBe(200);
    hitOrder.length = 0;
    const r2 = await failover("https://ignored", { method: "POST" });
    expect(r2.status).toBe(200);
    expect(hitOrder).toEqual([endpoints[1].url]);
    resetRpcHealthForTest();
  });

  it("requestAcrossEvmEndpoints records a provider failure and skips the dead primary on the next call", async () => {
    const { requestAcrossEvmEndpoints, resetRpcHealthForTest } = await import("./rpc");
    resetRpcHealthForTest();
    const endpoints = [
      { url: "https://primary.evm.example", tier: "primary" as const },
      { url: "https://fallback.evm.example", tier: "official" as const },
    ];
    const calls: string[] = [];
    const entries = endpoints.map((endpoint) => ({
      endpoint,
      request: async () => {
        calls.push(endpoint.url);
        if (endpoint.url === endpoints[0].url) throw new TypeError("fetch failed");
        return "0x1";
      },
    }));
    expect(await requestAcrossEvmEndpoints(entries, { method: "eth_blockNumber" })).toBe("0x1");
    expect(calls).toEqual([endpoints[0].url, endpoints[1].url]);
    // Endpoint order is re-chosen per request, so the next call starts on the healthy fallback
    // instead of paying the dead primary's timeout again.
    calls.length = 0;
    expect(await requestAcrossEvmEndpoints(entries, { method: "eth_blockNumber" })).toBe("0x1");
    expect(calls).toEqual([endpoints[1].url]);
    resetRpcHealthForTest();
  });

  it("requestAcrossEvmEndpoints propagates a revert without failover or a health penalty", async () => {
    const { orderRpcEndpointsByHealth, requestAcrossEvmEndpoints, resetRpcHealthForTest } = await import("./rpc");
    const { RpcRequestError } = await import("viem");
    resetRpcHealthForTest();
    const endpoints = [
      { url: "https://primary.evm.example", tier: "primary" as const },
      { url: "https://fallback.evm.example", tier: "official" as const },
    ];
    const revert = new RpcRequestError({
      body: {},
      error: { code: 3, message: "execution reverted" },
      url: endpoints[0].url,
    });
    const fallbackCalled = vi.fn();
    const entries = endpoints.map((endpoint) => ({
      endpoint,
      request: endpoint.url === endpoints[0].url ? async () => { throw revert; } : fallbackCalled,
    }));
    await expect(requestAcrossEvmEndpoints(entries, { method: "eth_estimateGas" })).rejects.toBe(revert);
    expect(fallbackCalled).not.toHaveBeenCalled();
    // A valid chain answer is not a dead endpoint: it still leads the next request.
    expect(orderRpcEndpointsByHealth(endpoints)[0].url).toBe(endpoints[0].url);
    resetRpcHealthForTest();
  });

  it("a JSON-RPC error body fails over without counting as a provider failure", async () => {
    const { orderRpcEndpointsByHealth, requestAcrossEvmEndpoints, resetRpcHealthForTest } = await import("./rpc");
    const { RpcRequestError } = await import("viem");
    resetRpcHealthForTest();
    const endpoints = [
      { url: "https://primary.evm.example", tier: "primary" as const },
      { url: "https://fallback.evm.example", tier: "official" as const },
    ];
    const calls: string[] = [];
    const entries = endpoints.map((endpoint) => ({
      endpoint,
      request: async () => {
        calls.push(endpoint.url);
        if (endpoint.url === endpoints[0].url) {
          throw new RpcRequestError({
            body: {},
            error: { code: -32000, message: "header not found" },
            url: endpoint.url,
          });
        }
        return "0x1";
      },
    }));
    expect(await requestAcrossEvmEndpoints(entries, { method: "eth_getBalance" })).toBe("0x1");
    expect(calls).toEqual([endpoints[0].url, endpoints[1].url]);
    // The endpoint answered (a JSON-RPC error is not a dead provider), so it still leads next call.
    expect(orderRpcEndpointsByHealth(endpoints)[0].url).toBe(endpoints[0].url);
    resetRpcHealthForTest();
  });
});
