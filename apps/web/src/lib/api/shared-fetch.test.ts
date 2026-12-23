import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NETWORK_MODE_HEADER } from "@/lib/network-mode";
import { NETWORK_MODE_STORAGE_KEY } from "@/lib/network-mode-client";
import {
  invalidateSharedFetch,
  dedupedJson,
  dedupedJsonMeta,
  resetSharedFetchForTest,
  shouldRunFallbackPoll,
} from "./shared-fetch";

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

describe("dedupedJson", () => {
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    resetSharedFetchForTest();
    fetchSpy = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchSpy);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("a detached session cannot cache its answer or remove a replacement request", async () => {
    const url = "/api/me";
    const old = Promise.withResolvers<Response>();
    const current = Promise.withResolvers<Response>();
    fetchSpy.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    const read = () => dedupedJsonMeta(url, { ttlMs: 5000 });
    const first = read();
    invalidateSharedFetch(url, { dropInflight: true });
    const second = read();
    old.resolve(jsonResponse({ id: "old" }));
    await first;
    const third = read();
    current.resolve(jsonResponse({ id: "new" }));
    expect((await third).data).toEqual({ id: "new" });
    await second;
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("collapses concurrent identical GETs into one request", async () => {
    const [a, b, c] = await Promise.all([
      dedupedJson("/api/bridge/quote"),
      dedupedJson("/api/bridge/quote"),
      dedupedJson("/api/bridge/quote"),
    ]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(a).toEqual({ ok: true });
    expect(b).toEqual(a);
    expect(c).toEqual(a);
  });

  it("collapses concurrent /api/tokenized-stocks GETs from parallel hook mounts", async () => {
    const [a, b] = await Promise.all([
      dedupedJsonMeta("/api/tokenized-stocks", { ttlMs: 5_000, timeoutMs: 8_000 }),
      dedupedJsonMeta("/api/tokenized-stocks", { ttlMs: 5_000, timeoutMs: 8_000 }),
    ]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(a.status).toBe(200);
    expect(b.data).toEqual({ ok: true });
    const again = await dedupedJsonMeta("/api/tokenized-stocks", { ttlMs: 5_000 });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(again.data).toEqual({ ok: true });
  });

  it("does NOT reuse a finished request without TTL, next call refetches", async () => {
    await dedupedJson("/api/bridge/quote");
    await dedupedJson("/api/bridge/quote");
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("TTL cache serves remounts inside the window without a new request", async () => {
    await dedupedJson("/api/bridge/quote", { ttlMs: 30_000 });
    const again = await dedupedJson("/api/bridge/quote", { ttlMs: 30_000 });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(again).toEqual({ ok: true });
  });

  it("expired TTL refetches", async () => {
    vi.useFakeTimers();
    try {
      await dedupedJson("/api/bridge/quote", { ttlMs: 1_000 });
      vi.setSystemTime(Date.now() + 2_000);
      await dedupedJson("/api/bridge/quote", { ttlMs: 1_000 });
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("different URLs fetch independently; errors resolve to null", async () => {
    fetchSpy.mockResolvedValueOnce(jsonResponse({ e: 1 }, 500));
    const bad = await dedupedJson("/api/a");
    expect(bad).toBeNull();
    const good = await dedupedJson("/api/b");
    expect(good).toEqual({ ok: true });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("sends x-fazer-network-mode header matching active mode (mainnet and testnet)", async () => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
    });
    for (const mode of ["mainnet", "testnet"] as const) {
      store.set(NETWORK_MODE_STORAGE_KEY, mode);
      await dedupedJson(`/api/wallet?check=${mode}`);
      const lastCall = fetchSpy.mock.calls.at(-1);
      const init = lastCall?.[1] as RequestInit | undefined;
      expect(new Headers(init?.headers).get(NETWORK_MODE_HEADER)).toBe(mode);
    }
  });
});

describe("dedupedJsonMeta", () => {
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    resetSharedFetchForTest();
    fetchSpy = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchSpy);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("keeps the HTTP status and shares one request", async () => {
    fetchSpy.mockResolvedValueOnce(jsonResponse({ error: "nope" }, 401));
    const [a, b] = await Promise.all([
      dedupedJsonMeta("/api/me"),
      dedupedJsonMeta("/api/me"),
    ]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(a.status).toBe(401);
    expect(a.data).toBeNull();
    expect(b.status).toBe(401);
  });

  it("a timed-out shared fetch settles as status 0 and frees the inflight slot", async () => {
    // A fetch that never resolves on its own must not wedge the dedupe map forever.
    fetchSpy.mockImplementation((_url: string, init?: RequestInit) => {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("Aborted", "AbortError")),
        );
      });
    });
    const hung = await dedupedJsonMeta("/api/me", { timeoutMs: 20 });
    expect(hung.status).toBe(0);

    // The next call issues a fresh request instead of joining the dead one.
    fetchSpy.mockResolvedValue(jsonResponse({ ok: true }));
    const recovered = await dedupedJsonMeta("/api/me", { timeoutMs: 20 });
    expect(recovered.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});

describe("shouldRunFallbackPoll", () => {
  it("polls only with subscribers while the stream is down and the tab is visible", () => {
    // stream healthy -> never poll
    expect(shouldRunFallbackPoll(3, true, "visible")).toBe(false);
    // stream down + visible + subscribers -> poll
    expect(shouldRunFallbackPoll(3, false, "visible")).toBe(true);
    // hidden tab -> paused
    expect(shouldRunFallbackPoll(3, false, "hidden")).toBe(false);
    // nobody listening -> never poll
    expect(shouldRunFallbackPoll(0, false, "visible")).toBe(false);
  });
});
