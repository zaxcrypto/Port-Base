import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  userId: "user-a" as string | null,
  mode: "mainnet" as "mainnet" | "testnet",
  fetchMock: vi.fn(),
}));

vi.mock("@/lib/active-user", () => ({
  getActiveUserId: () => state.userId,
}));

vi.mock("@/lib/network-mode-client", () => ({
  readNetworkMode: () => state.mode,
  networkModeHeaders: (extra?: Record<string, string>, mode?: string) => ({
    ...(extra ?? {}),
    "x-fazer-network-mode": mode ?? state.mode,
  }),
}));

vi.mock("@/lib/extension-bridge", () => ({
  extensionFetch: (...args: unknown[]) => state.fetchMock(...args),
  detachExtensionReads: () => {},
  resetExtensionBridgeForTests: () => {},
}));

import { dedupedJson, resetSharedFetchForTest } from "./shared-fetch";

describe("#109 shared-fetch isolation and coalescing", () => {
  beforeEach(() => {
    state.userId = "user-a";
    state.mode = "mainnet";
    state.fetchMock.mockReset();
    resetSharedFetchForTest();
  });

  afterEach(() => {
    resetSharedFetchForTest();
  });

  it("coalesces concurrent equivalent reads into one fetch", async () => {
    let resolveFetch!: (res: Response) => void;
    state.fetchMock.mockImplementationOnce(
      () => new Promise<Response>((resolve) => { resolveFetch = resolve; }),
    );
    const p1 = dedupedJson("/api/wallet", { ttlMs: 10_000 });
    const p2 = dedupedJson("/api/wallet", { ttlMs: 10_000 });
    resolveFetch(new Response(JSON.stringify({ balance: "10" }), { status: 200 }));
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(state.fetchMock).toHaveBeenCalledTimes(1);
    expect(r1).toEqual({ balance: "10" });
    expect(r2).toEqual({ balance: "10" });
  });

  it("does not coalesce authProbe and standard reads for the same URL", async () => {
    state.fetchMock.mockImplementation(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    await Promise.all([
      dedupedJson("/api/me", { authProbe: true }),
      dedupedJson("/api/me", { authProbe: false }),
    ]);
    expect(state.fetchMock).toHaveBeenCalledTimes(2);
  });

  it("prevents a late response from user A from populating user B's cache after account switch", async () => {
    let resolveA!: (res: Response) => void;
    state.fetchMock
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveA = resolve; }))
      .mockImplementationOnce(async () => new Response(JSON.stringify({ balance: "B-20" }), { status: 200 }));

    const reqA = dedupedJson("/api/wallet", { ttlMs: 60_000 });
    // Switch account A -> B before A resolves.
    state.userId = "user-b";
    const resB = await dedupedJson("/api/wallet", { ttlMs: 60_000 });
    expect(resB).toEqual({ balance: "B-20" });

    // Resolve A last.
    resolveA(new Response(JSON.stringify({ balance: "A-99" }), { status: 200 }));
    await reqA;

    // B's cache must still serve B-20, never A-99.
    const cachedB = await dedupedJson("/api/wallet", { ttlMs: 60_000 });
    expect(cachedB).toEqual({ balance: "B-20" });
    expect(state.fetchMock).toHaveBeenCalledTimes(2);
  });

  it("isolates mainnet and testnet caches when mode switches mid-flight", async () => {
    let resolveMainnet!: (res: Response) => void;
    state.fetchMock
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveMainnet = resolve; }))
      .mockImplementationOnce(async () => new Response(JSON.stringify({ balance: "testnet-5" }), { status: 200 }));

    const reqMainnet = dedupedJson("/api/wallet", { ttlMs: 60_000 });
    state.mode = "testnet";
    const resTestnet = await dedupedJson("/api/wallet", { ttlMs: 60_000 });
    expect(resTestnet).toEqual({ balance: "testnet-5" });

    resolveMainnet(new Response(JSON.stringify({ balance: "mainnet-500" }), { status: 200 }));
    await reqMainnet;

    const cachedTestnet = await dedupedJson("/api/wallet", { ttlMs: 60_000 });
    expect(cachedTestnet).toEqual({ balance: "testnet-5" });
  });
});
