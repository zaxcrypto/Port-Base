import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  deleteWalletRouteSyncEntriesForUser,
  clearWalletRouteSyncCacheForTests,
  runCoalescedWalletSync,
  WALLET_ROUTE_SYNC_TTL_MS,
} from "./wallet-route-sync";

describe("runCoalescedWalletSync", () => {
  beforeEach(() => {
    clearWalletRouteSyncCacheForTests();
  });

  it("caches non-forced wallet reads for 60 seconds", () => {
    expect(WALLET_ROUTE_SYNC_TTL_MS).toBe(60_000);
  });

  it("coalesces 5 concurrent requests for the same user into 1 upstream call", async () => {
    let resolveLoader!: (value: { balance: string }) => void;
    const loader = vi.fn(
      () =>
        new Promise<{ balance: string }>((resolve) => {
          resolveLoader = resolve;
        }),
    );

    const calls = Array.from({ length: 5 }, () => runCoalescedWalletSync("user-a", "testnet", loader));
    expect(loader).toHaveBeenCalledTimes(1);

    resolveLoader({ balance: "412.75" });
    const results = await Promise.all(calls);

    expect(results.map((r) => r.value.balance)).toEqual(["412.75", "412.75", "412.75", "412.75", "412.75"]);
    expect(results[0]?.coalesced).toBe(false);
    expect(results.slice(1).every((r) => r.coalesced)).toBe(true);
  });

  it("serves warm 15s TTL cache hits and bypasses cache when force is true", async () => {
    let now = 1_000_000;
    const loader = vi
      .fn<() => Promise<{ balance: string }>>()
      .mockResolvedValueOnce({ balance: "100.00" })
      .mockResolvedValueOnce({ balance: "125.00" })
      .mockResolvedValueOnce({ balance: "150.00" });

    const first = await runCoalescedWalletSync("user-a", "testnet", loader, { now: () => now });
    expect(first).toEqual({ value: { balance: "100.00" }, cacheHit: false, coalesced: false });

    now += WALLET_ROUTE_SYNC_TTL_MS - 1;
    const cached = await runCoalescedWalletSync("user-a", "testnet", loader, { now: () => now });
    expect(cached).toEqual({ value: { balance: "100.00" }, cacheHit: true, coalesced: false });
    expect(loader).toHaveBeenCalledTimes(1);

    const forced = await runCoalescedWalletSync("user-a", "testnet", loader, { force: true, now: () => now });
    expect(forced).toEqual({ value: { balance: "125.00" }, cacheHit: false, coalesced: false });
    expect(loader).toHaveBeenCalledTimes(2);

    now += WALLET_ROUTE_SYNC_TTL_MS + 1;
    const expired = await runCoalescedWalletSync("user-a", "testnet", loader, { now: () => now });
    expect(expired).toEqual({ value: { balance: "150.00" }, cacheHit: false, coalesced: false });
    expect(loader).toHaveBeenCalledTimes(3);
  });

  it("isolates cache entries strictly by userId and networkMode", async () => {
    const loaderA = vi.fn<() => Promise<{ balance: string }>>().mockResolvedValue({ balance: "9105.00" });
    const loaderB = vi.fn<() => Promise<{ balance: string }>>().mockResolvedValue({ balance: "0" });
    const loaderAMainnet = vi.fn<() => Promise<{ balance: string }>>().mockResolvedValue({ balance: "12.00" });

    const a = await runCoalescedWalletSync("user-a", "testnet", loaderA);
    const b = await runCoalescedWalletSync("user-b", "testnet", loaderB);
    const aMainnet = await runCoalescedWalletSync("user-a", "mainnet", loaderAMainnet);

    expect(a.value.balance).toBe("9105.00");
    expect(b.value.balance).toBe("0");
    expect(aMainnet.value.balance).toBe("12.00");
  });
});

it("a pre-payment read cannot overwrite the post-payment result", async () => {
  const old = Promise.withResolvers<number>();
  const first = runCoalescedWalletSync("payer", "mainnet", () => old.promise);
  deleteWalletRouteSyncEntriesForUser("payer");
  const read = () => runCoalescedWalletSync("payer", "mainnet", async () => 8);
  expect((await read()).value).toBe(8);
  old.resolve(10);
  await first;
  expect(await read()).toMatchObject({ value: 8, cacheHit: true });
});
