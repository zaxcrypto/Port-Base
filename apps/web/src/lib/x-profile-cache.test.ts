import { describe, expect, it } from "vitest";
import {
  clearXProfileMemoryCacheForTests,
  getCachedXProfilePublic,
  invalidateXProfilePublicCache,
  invalidateXProfilePublicCacheSafe,
  X_PROFILE_ACTIVE_TTL_MS,
  X_PROFILE_EMPTY_TTL_MS,
  xProfileCacheKey,
  type RedisTransport,
} from "./x-profile-cache";

const activePayload = { connected: true, pendingCount: 0 };
const pendingPayload = { connected: false, pendingCount: 2 };
const emptyPayload = { connected: false, pendingCount: 0 };

/** A fake Upstash transport over an in-memory store, with command recording. */
function fakeRedis() {
  const store = new Map<string, { v: string; ttl: number }>();
  const calls: string[][] = [];
  const transport: RedisTransport = async (commands) =>
    commands.map((cmd) => {
      calls.push([...cmd]);
      if (cmd[0] === "GET") return store.get(cmd[1]!)?.v ?? null;
      if (cmd[0] === "SETEX") {
        store.set(cmd[1]!, { v: cmd[3]!, ttl: Number(cmd[2]) });
        return "OK";
      }
      if (cmd[0] === "DEL") {
        for (const key of cmd.slice(1)) store.delete(key);
        return 1;
      }
      return null;
    });
  return { store, calls, transport };
}

describe("xProfileCacheKey", () => {
  it("keys by the numeric ID when known, else the lowercase handle", () => {
    expect(xProfileCacheKey("mainnet", "Jesse", "44196397")).toBe("xprofile:v1:mainnet:id:44196397");
    expect(xProfileCacheKey("testnet", "Jesse", null)).toBe("xprofile:v1:testnet:h:jesse");
    expect(xProfileCacheKey("mainnet", "Jesse")).toBe("xprofile:v1:mainnet:h:jesse");
  });
});

describe("getCachedXProfilePublic", () => {
  it("serves repeats from the L1 cache and writes through to Redis", async () => {
    clearXProfileMemoryCacheForTests();
    const { store, calls, transport } = fakeRedis();
    let loads = 0;
    const loader = async () => {
      loads += 1;
      return { ...activePayload };
    };
    const first = await getCachedXProfilePublic({ networkMode: "mainnet", handle: "jesse" }, loader, { transport });
    expect(first.connected).toBe(true);
    const again = await getCachedXProfilePublic({ networkMode: "mainnet", handle: "jesse" }, loader, { transport });
    expect(loads).toBe(1);
    expect(again.connected).toBe(true);
    // One GET miss then one SETEX write.
    const ops = calls.map((c) => c[0]);
    expect(ops).toEqual(["GET", "SETEX"]);
    expect(store.get("xprofile:v1:mainnet:h:jesse")?.ttl).toBe(60);
  });

  it("serves from Redis across instances, hydrating L1", async () => {
    clearXProfileMemoryCacheForTests();
    const { transport, store } = fakeRedis();
    store.set("xprofile:v1:mainnet:h:jesse", { v: JSON.stringify({ t: X_PROFILE_ACTIVE_TTL_MS, v: activePayload }), ttl: 60 });
    let loads = 0;
    const res = await getCachedXProfilePublic({ networkMode: "mainnet", handle: "jesse" }, async () => {
      loads += 1;
      return { ...emptyPayload };
    }, { transport });
    expect(res.connected).toBe(true);
    expect(loads).toBe(0);
  });

  it("differentiates TTLs: 60s active and 300s empty", async () => {
    clearXProfileMemoryCacheForTests();
    let now = 1_000_000;
    // L1 only (transport: null) so the fake Redis clock cannot extend expired entries.
    const deps = { transport: null, now: () => now };
    let activeLoads = 0;
    let emptyLoads = 0;
    const activeLoader = async () => {
      activeLoads += 1;
      return { ...pendingPayload };
    };
    const emptyLoader = async () => {
      emptyLoads += 1;
      return { ...emptyPayload };
    };
    await getCachedXProfilePublic({ networkMode: "mainnet", handle: "busy" }, activeLoader, deps);
    await getCachedXProfilePublic({ networkMode: "mainnet", handle: "ghost" }, emptyLoader, deps);

    now += X_PROFILE_ACTIVE_TTL_MS + 1;
    await getCachedXProfilePublic({ networkMode: "mainnet", handle: "busy" }, activeLoader, deps);
    await getCachedXProfilePublic({ networkMode: "mainnet", handle: "ghost" }, emptyLoader, deps);
    expect(activeLoads).toBe(2);
    expect(emptyLoads).toBe(1);

    now += X_PROFILE_EMPTY_TTL_MS;
    await getCachedXProfilePublic({ networkMode: "mainnet", handle: "ghost" }, emptyLoader, deps);
    expect(emptyLoads).toBe(2);
  });

  it("coalesces concurrent misses into one loader call", async () => {
    clearXProfileMemoryCacheForTests();
    let loads = 0;
    const loader = async () => {
      loads += 1;
      await new Promise((r) => setTimeout(r, 10));
      return { ...activePayload };
    };
    const [a, b] = await Promise.all([
      getCachedXProfilePublic({ networkMode: "mainnet", handle: "jesse" }, loader, { transport: null }),
      getCachedXProfilePublic({ networkMode: "mainnet", handle: "jesse" }, loader, { transport: null }),
      getCachedXProfilePublic({ networkMode: "mainnet", handle: "Jesse" }, loader, { transport: null }),
    ]);
    expect(loads).toBe(1);
    expect(a).toBe(b);
  });

  it("degrades to a live lookup when Redis fails, and never throws", async () => {
    clearXProfileMemoryCacheForTests();
    const transport: RedisTransport = async () => {
      throw new Error("redis down");
    };
    let loads = 0;
    const res = await getCachedXProfilePublic({ networkMode: "mainnet", handle: "jesse" }, async () => {
      loads += 1;
      return { ...activePayload };
    }, { transport });
    expect(res.connected).toBe(true);
    expect(loads).toBe(1);
    // Invalidation is also fire-and-forget safe.
    await expect(invalidateXProfilePublicCache({ handle: "jesse" }, { transport })).resolves.toBeUndefined();
    expect(() => invalidateXProfilePublicCacheSafe({ handle: "jesse" })).not.toThrow();
  });
});

describe("invalidateXProfilePublicCache", () => {
  it("deletes handle and ID keys across both modes when unscoped", async () => {
    clearXProfileMemoryCacheForTests();
    const { store, transport } = fakeRedis();
    const params = { networkMode: "mainnet" as const, handle: "Jesse" };
    await getCachedXProfilePublic(params, async () => ({ ...emptyPayload }), { transport });
    await getCachedXProfilePublic({ ...params, xUserId: "44196397" }, async () => ({ ...emptyPayload }), { transport });
    expect(store.has("xprofile:v1:mainnet:h:jesse")).toBe(true);
    expect(store.has("xprofile:v1:mainnet:id:44196397")).toBe(true);

    await invalidateXProfilePublicCache({ handle: "Jesse", xUserId: "44196397" }, { transport });
    for (const key of [
      "xprofile:v1:mainnet:h:jesse",
      "xprofile:v1:mainnet:id:44196397",
      "xprofile:v1:testnet:h:jesse",
      "xprofile:v1:testnet:id:44196397",
    ]) {
      expect(store.has(key), key).toBe(false);
    }
    // The next read reloads.
    let loads = 0;
    await getCachedXProfilePublic(params, async () => {
      loads += 1;
      return { ...emptyPayload };
    }, { transport });
    expect(loads).toBe(1);
  });

  it("scopes deletion to one mode when networkMode is given", async () => {
    clearXProfileMemoryCacheForTests();
    const { store, transport } = fakeRedis();
    for (const mode of ["mainnet", "testnet"] as const) {
      await getCachedXProfilePublic({ networkMode: mode, handle: "jesse" }, async () => ({ ...emptyPayload }), { transport });
    }
    await invalidateXProfilePublicCache({ networkMode: "testnet", handle: "jesse" }, { transport });
    expect(store.has("xprofile:v1:testnet:h:jesse")).toBe(false);
    expect(store.has("xprofile:v1:mainnet:h:jesse")).toBe(true);
  });
});
