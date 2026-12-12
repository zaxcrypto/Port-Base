import { describe, expect, it, vi } from "vitest";
import { cachedVaultState, invalidateVaultStateCache } from "./vault-state-cache";

describe("cachedVaultState", () => {
  it("serves the cached payload within the TTL", async () => {
    const load = vi.fn(async () => ({ positions: [1] }));
    const first = await cachedVaultState("u1", load);
    const second = await cachedVaultState("u1", load);
    expect(first).toBe(second);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("is keyed per user", async () => {
    const load = vi.fn(async () => ({}));
    await cachedVaultState("u-a", load);
    await cachedVaultState("u-b", load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("invalidation forces a fresh load", async () => {
    const load = vi.fn(async () => ({}));
    await cachedVaultState("u2", load);
    invalidateVaultStateCache("u2");
    await cachedVaultState("u2", load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("refreshes after the TTL elapses", async () => {
    vi.useFakeTimers();
    try {
      const load = vi.fn(async () => ({}));
      await cachedVaultState("u3", load);
      vi.advanceTimersByTime(8_001);
      await cachedVaultState("u3", load);
      expect(load).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never caches a failure: the next call retries the load", async () => {
    let calls = 0;
    const load = vi.fn(async () => {
      calls++;
      if (calls === 1) throw new Error("rpc down");
      return { positions: [] };
    });
    await expect(cachedVaultState("u4", load)).rejects.toThrow("rpc down");
    await expect(cachedVaultState("u4", load)).resolves.toEqual({ positions: [] });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("coalesces concurrent loads into one upstream call", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const load = vi.fn(async () => {
      await gate;
      return { ok: true };
    });
    const a = cachedVaultState("u5", load);
    const b = cachedVaultState("u5", load);
    release();
    await Promise.all([a, b]);
    expect(load).toHaveBeenCalledTimes(1);
  });
});
