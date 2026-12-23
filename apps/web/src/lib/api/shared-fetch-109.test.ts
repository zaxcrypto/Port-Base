import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  userId: "user-a" as string | null,
  mode: "mainnet" as "mainnet" | "testnet",
}));

vi.mock("@/lib/active-user", () => ({
  getActiveUserId: () => state.userId,
}));

vi.mock("@/lib/network-mode-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/network-mode-client")>();
  return {
    ...actual,
    readNetworkMode: () => state.mode,
    networkModeHeaders: (extra?: HeadersInit, mode?: string) => {
      const h = new Headers(extra);
      h.set("x-fazer-network-mode", mode ?? state.mode);
      return h;
    },
  };
});

// Uses BOTH the real shared-fetch AND the real extension-bridge modules; only globalThis.fetch is mocked.
import { AUTH_PROBE_HEADER } from "@/lib/auth-latch";
import { extensionFetch } from "@/lib/extension-bridge";
import { dedupedJsonMeta, resetSharedFetchForTest } from "./shared-fetch";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("#109 shared-fetch + extension-bridge end-to-end isolation", () => {
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    state.userId = "user-a";
    state.mode = "mainnet";
    resetSharedFetchForTest();
    fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("coalesces same-scope concurrent reads into one transport call", async () => {
    fetchSpy.mockImplementation(async () => json({ id: "user-a" }));
    const [a, b] = await Promise.all([
      dedupedJsonMeta("/api/me", { ttlMs: 5_000 }),
      dedupedJsonMeta("/api/me", { ttlMs: 5_000 }),
    ]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(a.data).toEqual({ id: "user-a" });
    expect(b.data).toEqual({ id: "user-a" });
  });

  it("never collides standard /api/me and authProbe reads in EITHER registry (in-flight or settled)", async () => {
    const stdDeferred = Promise.withResolvers<Response>();
    const probeDeferred = Promise.withResolvers<Response>();
    fetchSpy.mockImplementation((_url: string, init?: RequestInit) => {
      const isProbe = new Headers(init?.headers).get(AUTH_PROBE_HEADER) === "1";
      return isProbe ? probeDeferred.promise : stdDeferred.promise;
    });

    const stdRead = dedupedJsonMeta("/api/me", { ttlMs: 5_000 });
    const probeRead = dedupedJsonMeta("/api/me", { ttlMs: 5_000, authProbe: true });
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    stdDeferred.resolve(json({ kind: "std" }));
    probeDeferred.resolve(json({ kind: "probe" }));
    const [stdRes, probeRes] = await Promise.all([stdRead, probeRead]);
    expect(stdRes.data).toEqual({ kind: "std" });
    expect(probeRes.data).toEqual({ kind: "probe" });

    // Inside settled reuse window, each scope keeps its own answer.
    const stdAgain = await dedupedJsonMeta("/api/me", { ttlMs: 5_000 });
    const probeAgain = await dedupedJsonMeta("/api/me", { ttlMs: 5_000, authProbe: true });
    expect(stdAgain.data).toEqual({ kind: "std" });
    expect(probeAgain.data).toEqual({ kind: "probe" });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("isolates A pending -> logout -> B sign-in -> A resolves last across both registries", async () => {
    const aDeferred = Promise.withResolvers<Response>();
    const bDeferred = Promise.withResolvers<Response>();
    fetchSpy.mockReturnValueOnce(aDeferred.promise).mockReturnValueOnce(bDeferred.promise);

    state.userId = "user-a";
    const readA = dedupedJsonMeta("/api/me", { ttlMs: 5_000 });

    // Logout -> User B signs in while A is still in flight.
    state.userId = null;
    state.userId = "user-b";
    const readB = dedupedJsonMeta("/api/me", { ttlMs: 5_000 });
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    // B resolves, then A resolves last.
    bDeferred.resolve(json({ id: "user-b" }));
    aDeferred.resolve(json({ id: "user-a" }));
    const [resB, resA] = await Promise.all([readB, readA]);
    expect(resB.data).toEqual({ id: "user-b" });
    expect(resA.data).toEqual({ id: "user-a" });

    // Subsequent read for B must still return B, never A.
    const bRepeat = await dedupedJsonMeta("/api/me", { ttlMs: 5_000 });
    expect(bRepeat.data).toEqual({ id: "user-b" });
  });

  it("does not cancel a peer when one consumer aborts a shared extensionFetch read", async () => {
    const deferred = Promise.withResolvers<Response>();
    fetchSpy.mockImplementation(async () => deferred.promise);

    const c1 = new AbortController();
    const c2 = new AbortController();
    const p1 = extensionFetch("/api/me", { signal: c1.signal, headers: { "x-fazer-network-mode": "mainnet" } });
    const p2 = extensionFetch("/api/me", { signal: c2.signal, headers: { "x-fazer-network-mode": "mainnet" } });

    c1.abort();
    await expect(p1).rejects.toThrow();

    deferred.resolve(json({ id: "user-a" }));
    const r2 = await p2;
    expect(r2.status).toBe(200);
    expect(await r2.json()).toEqual({ id: "user-a" });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
