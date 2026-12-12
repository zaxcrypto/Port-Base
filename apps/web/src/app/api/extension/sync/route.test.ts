import { afterEach, describe, expect, it, vi } from "vitest";
import { respondWithEtag } from "@/lib/etag";

describe("respondWithEtag", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns 200 with deterministic weak ETag and returns 304 Not Modified when If-None-Match matches", async () => {
    const payload = {
      auth: { authenticated: true, userId: "user_1", handle: "zax", email: "zax@fazer.pro" },
      appLock: { locked: false },
      networkMode: "testnet",
      wallet: { address: "0xabc", blockchain: "ARC-TESTNET", totalUsdc: "42.50", defaultChain: "arc", balancesByChain: { arc: 42.5 } },
    };

    const first = respondWithEtag(new Request("https://fazer.pro/api/extension/sync"), payload);
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag");
    expect(etag).toMatch(/^W\/"[0-9a-f]{16}"$/);
    expect(first.headers.get("cache-control")).toBe("private, no-store");
    expect(await first.json()).toEqual(payload);

    const notModified = respondWithEtag(
      new Request("https://fazer.pro/api/extension/sync", {
        headers: { "if-none-match": etag! },
      }),
      payload,
    );
    expect(notModified.status).toBe(304);
    expect(notModified.headers.get("etag")).toBe(etag);
    expect(await notModified.text()).toBe("");

    const updated = respondWithEtag(
      new Request("https://fazer.pro/api/extension/sync", {
        headers: { "if-none-match": etag! },
      }),
      { ...payload, wallet: { ...payload.wallet, totalUsdc: "50.00" } },
    );
    expect(updated.status).toBe(200);
    expect(updated.headers.get("etag")).not.toBe(etag);
  });
});
