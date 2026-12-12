import { afterEach, describe, expect, it, vi } from "vitest";
import type { Address } from "viem";
import type { Database } from "@/db/client";
import { clearWalletBalanceCacheForTests, setWalletBalanceSnapshot } from "./wallet-balance-cache";
import { describeWalletSyncError } from "./wallet-sync-error";
import { UpstreamError, WalletNotAccessibleError } from "./upstream";
import {
  assertUsdcDecimals,
  ensureWallet,
  LegacyScaWalletError,
  readUsdcBalance,
  resetWalletValidationFailuresForTest,
  readUsdcBalanceCachedWithMeta,
  WALLET_BALANCE_READ_TIMEOUT_MS,
  walletIdempotencyKey,
  walletResponseFor,
  type UsdcReader,
  type WalletProvider,
} from "./wallets";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

afterEach(() => {
  vi.useRealTimers();
  clearWalletBalanceCacheForTests();
});

describe("walletIdempotencyKey", () => {
  it("is a stable v4-format UUID per user, so every retry asks Circle for the same wallet", () => {
    expect(walletIdempotencyKey("usr_1")).toMatch(UUID);
    expect(walletIdempotencyKey("usr_1")).toBe(walletIdempotencyKey("usr_1"));
    expect(walletIdempotencyKey("usr_2")).not.toBe(walletIdempotencyKey("usr_1"));
  });
});

/** A fake chain reader standing in for viem's readContract against USDC at 0x3600…0000. */
function reader(values: { decimals?: number; balance?: bigint }): UsdcReader & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async readContract({ functionName }) {
      calls.push(functionName);
      if (functionName === "decimals") return values.decimals ?? 6;
      return values.balance ?? 0n;
    },
  };
}

describe("readUsdcBalance", () => {
  it("reads the balance on-chain and formats it with 6 decimals", async () => {
    const r = reader({ balance: 125_500_000n });
    expect(await readUsdcBalance(r, `0x${"ab".repeat(20)}`)).toBe("125.5");
  });

  it("formats an empty wallet as 0", async () => {
    expect(await readUsdcBalance(reader({ balance: 0n }), `0x${"ab".repeat(20)}`)).toBe("0");
  });
});

describe("readUsdcBalanceCachedWithMeta user isolation", () => {
  it("deduplicates a user's repeated display read but never shares it across users", async () => {
    let balanceReads = 0;
    const r: UsdcReader = {
      async readContract({ functionName }) {
        if (functionName === "decimals") return 6;
        balanceReads += 1;
        return 125_500_000n;
      },
    };
    const address = "0xABABABABABABABABABABABABABABABABABABABAB" as Address;

    await expect(readUsdcBalanceCachedWithMeta(r, address, { userId: "user-a" })).resolves.toMatchObject({ balance: "125.5" });
    await expect(readUsdcBalanceCachedWithMeta(r, address, { userId: "user-a" })).resolves.toMatchObject({ balance: "125.5" });
    expect(balanceReads).toBe(1);

    await expect(readUsdcBalanceCachedWithMeta(r, address, { userId: "user-b" })).resolves.toMatchObject({ balance: "125.5" });
    expect(balanceReads).toBe(2);
  });
});

describe("assertUsdcDecimals", () => {
  it("passes when the chain reports 6 decimals", async () => {
    await expect(assertUsdcDecimals(reader({ decimals: 6 }))).resolves.toBeUndefined();
  });

  it("refuses to continue if USDC's decimals ever change, instead of moving the wrong amount", async () => {
    await expect(assertUsdcDecimals(reader({ decimals: 18 }))).rejects.toThrow(/decimals/);
  });
});

describe("walletResponseFor balance read bound", () => {
  const address = "0xabababababababababababababababababababab" as Address;

  function dbWithStoredWallet(): Database {
    const row = { circleWalletId: "circle-wallet-1", address, networkMode: "mainnet" };
    return {
      select: () => ({
        from: () => ({
          where: async () => [row],
        }),
      }),
    } as unknown as Database;
  }

  const provider: WalletProvider = {
    async findUserWallet() {
      throw new Error("stored wallet test should not call Circle");
    },
    async createUserWallet() {
      throw new Error("stored wallet test should not call Circle");
    },
  };

  function hangingBalanceReader(): UsdcReader {
    return {
      async readContract({ functionName }) {
        if (functionName === "decimals") return 6;
        return new Promise(() => {});
      },
    };
  }

  it("rejects a hung chain read inside the bounded display timeout when no snapshot exists", async () => {
    vi.useFakeTimers();
    let settled = false;
    const outcome = walletResponseFor(dbWithStoredWallet(), "user-no-snapshot", provider, hangingBalanceReader()).then(
      () => "resolved",
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    ).then((result) => {
      settled = true;
      return result;
    });

    await vi.advanceTimersByTimeAsync(WALLET_BALANCE_READ_TIMEOUT_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    await expect(outcome).resolves.toContain(`wallet balance read timed out after ${WALLET_BALANCE_READ_TIMEOUT_MS}ms`);
    expect(settled).toBe(true);
  });

  it("serves the in-memory snapshot when the bounded chain read times out", async () => {
    vi.useFakeTimers();
    setWalletBalanceSnapshot("user-with-snapshot", "mainnet", {
      balance: "9.25",
      balanceReadAt: 123_456,
      multichain: {},
    });
    const response = walletResponseFor(dbWithStoredWallet(), "user-with-snapshot", provider, hangingBalanceReader());

    await vi.advanceTimersByTimeAsync(WALLET_BALANCE_READ_TIMEOUT_MS);

    await expect(response).resolves.toMatchObject({
      wallet: {
        balance: "9.25",
        balanceReadAt: 123_456,
        stale: true,
        source: "cache",
      },
    });
  });

  it("serves the persistent DB LKG snapshot on a cold instance when live RPC fails with 429 or timeout", async () => {
    const dbWithLkg = {
      ...dbWithStoredWallet(),
      execute: vi
        .fn()
        .mockResolvedValueOnce({ rows: [] }) // CREATE TABLE IF NOT EXISTS
        .mockResolvedValueOnce({
          rows: [
            {
              wallet_address: address,
              balance: "412.75",
              multichain_json: { base: { usdc: 10, gas: 0.01 } },
              synced_at_ms: 999_000,
            },
          ],
        }),
    } as unknown as Database;

    const rateLimitedReader: UsdcReader = {
      async readContract({ functionName }) {
        if (functionName === "decimals") return 6;
        throw new Error("429 Too Many Requests");
      },
    };

    const response = await walletResponseFor(dbWithLkg, "user-cold-db-lkg", provider, rateLimitedReader);
    expect(response).toMatchObject({
      wallet: {
        balance: "412.75",
        balanceReadAt: 999_000,
        stale: true,
        source: "cache",
      },
    });
  });

  it("degrades to a stale 200 payload on immediate ARC-TESTNET RPC rejection when degradeOnBalanceError is enabled", async () => {
    const failingReader: UsdcReader = {
      async readContract() {
        throw new Error("RPC node rejected ARC-TESTNET call");
      },
    };
    const response = await walletResponseFor(dbWithStoredWallet(), "user-arc-degraded", provider, failingReader, {
      networkMode: "testnet",
      degradeOnBalanceError: true,
    });
    expect(response).toMatchObject({
      wallet: {
        address,
        blockchain: "ARC-TESTNET",
        networkMode: "testnet",
        balance: "0",
        balanceReadAt: 0,
        stale: true,
        source: "cache",
      },
    });
  });

  it("proceeds with a stored DB wallet when Circle validation fails and failOpenValidationOnUpstreamError is enabled", async () => {
    const failingValidationProvider: WalletProvider = {
      ...provider,
      async validateStoredWallet() {
        const axiosErr = Object.assign(new Error("Request failed with status code 429"), {
          response: { status: 429, data: { code: 156001, message: "Too many requests" } },
          config: { url: "https://api.circle.com/v1/w3s/wallets/secret-id" },
        });
        throw axiosErr;
      },
    };

    const wallet = await ensureWallet(dbWithStoredWallet(), "user-fail-open", failingValidationProvider, {
      networkMode: "testnet",
      failOpenValidationOnUpstreamError: true,
    });
    expect(wallet.address).toBe(address);

    // Default (strict money path) still rejects.
    await expect(
      ensureWallet(dbWithStoredWallet(), "user-strict", failingValidationProvider, { networkMode: "testnet" }),
    ).rejects.toThrow(/wallet service/);

    // LegacyScaWalletError is NEVER swallowed even with failOpenValidationOnUpstreamError.
    const scaProvider: WalletProvider = {
      ...provider,
      async validateStoredWallet() {
        throw new LegacyScaWalletError();
      },
    };
    await expect(
      ensureWallet(dbWithStoredWallet(), "user-sca", scaProvider, {
        networkMode: "testnet",
        failOpenValidationOnUpstreamError: true,
      }),
    ).rejects.toBeInstanceOf(LegacyScaWalletError);
  });

describe("ensureWallet deterministic provider rejection (Circle 404 / 156001)", () => {
  const notFound = () =>
    Object.assign(new Error("Request failed with status code 404"), {
      response: { status: 404, data: { code: 156001, message: "Cannot find target wallet in the system." } },
      config: { url: "https://api.circle.com/v1/w3s/wallets/secret-id" },
    });

  it("fails strict money paths with WalletNotAccessibleError instead of a false 'couldn't reach'", async () => {
    resetWalletValidationFailuresForTest();
    const notFoundProvider: WalletProvider = { ...provider, async validateStoredWallet() { throw notFound(); } };
    const err = await ensureWallet(dbWithStoredWallet(), "user-404-strict", notFoundProvider, { networkMode: "testnet" }).catch((e) => e);
    expect(err).toBeInstanceOf(WalletNotAccessibleError);
    expect((err as Error).message).not.toMatch(/couldn't reach/i);
  });

  it("caches the verdict so a second strict call fails fast without re-asking the provider", async () => {
    resetWalletValidationFailuresForTest();
    let calls = 0;
    const notFoundProvider: WalletProvider = { ...provider, async validateStoredWallet() { calls += 1; throw notFound(); } };
    await expect(ensureWallet(dbWithStoredWallet(), "user-404-cache", notFoundProvider, { networkMode: "testnet" })).rejects.toBeInstanceOf(WalletNotAccessibleError);
    const after = calls;
    await expect(ensureWallet(dbWithStoredWallet(), "user-404-cache", notFoundProvider, { networkMode: "testnet" })).rejects.toBeInstanceOf(WalletNotAccessibleError);
    expect(calls).toBe(after);
  });

  it("keeps read-only fail-open callers on the stored wallet", async () => {
    resetWalletValidationFailuresForTest();
    const notFoundProvider: WalletProvider = { ...provider, async validateStoredWallet() { throw notFound(); } };
    const wallet = await ensureWallet(dbWithStoredWallet(), "user-404-open", notFoundProvider, {
      networkMode: "testnet",
      failOpenValidationOnUpstreamError: true,
    });
    expect(wallet.address).toBe(address);
  });
});
});

describe("describeWalletSyncError", () => {
  it("unwraps UpstreamError causes and strips secret paths from RPC/provider URLs", () => {
    const root = Object.assign(new Error("HTTP request failed"), {
      status: 403,
      code: "RPC_FORBIDDEN",
      url: "https://arc-testnet.g.alchemy.com/v2/SUPER_SECRET_API_KEY?foo=bar",
    });
    const wrapped = new UpstreamError("the wallet service", { cause: root });
    const details = describeWalletSyncError(wrapped);

    expect(details.error).toContain("wallet service");
    expect(details.cause).toBe("HTTP request failed");
    expect(details.httpStatus).toBe(403);
    expect(details.providerCode).toBe("RPC_FORBIDDEN");
    expect(details.host).toBe("arc-testnet.g.alchemy.com");
    expect(JSON.stringify(details)).not.toContain("SUPER_SECRET_API_KEY");
  });
});
