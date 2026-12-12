import { beforeEach, describe, expect, it, vi } from "vitest";

const isCircleConfiguredMock = vi.fn();
const walletResponseForMock = vi.fn();
const resolveUserChainWalletMock = vi.fn();
const listUserCircleWalletsMock = vi.fn();
const readBasePortfolioMock = vi.fn();
const ethPriceMock = vi.fn();
const logErrorMock = vi.fn();
const logWarnMock = vi.fn();
const requireUserAllowingSetupMock = vi.fn();
const selectRows: unknown[][] = [];

const dbMock = vi.fn(() => ({
  select: () => ({
    from: () => ({
      where: () => ({
        limit: async () => selectRows.shift() ?? [],
      }),
    }),
  }),
}));

vi.mock("next/server", () => ({
  connection: vi.fn(async () => {}),
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({ get: vi.fn() })),
}));

vi.mock("@/db/client", () => ({
  db: () => dbMock(),
}));

vi.mock("@/lib/api/mocks", () => ({
  getDynamicMockWallet: vi.fn(),
  mockMode: () => false,
  resetDynamicMockWallet: vi.fn(),
}));

vi.mock("@/lib/env", () => ({
  isWalletEnvironmentConfigured: (...args: unknown[]) => isCircleConfiguredMock(...args),
}));

vi.mock("@/lib/session", () => ({
  requireUserAllowingSetup: () => requireUserAllowingSetupMock(),
}));

vi.mock("@/lib/app-lock", () => ({
  requireAppLockReadAccess: vi.fn(async () => null),
}));

const limitRequestMock = vi.fn<(key: string, limit: number) => Promise<Response | null>>(async () => null);

vi.mock("@/lib/rate-limit", () => ({
  limitRequest: (key: string, limit: number) => limitRequestMock(key, limit),
}));

vi.mock("@/lib/log", () => ({
  log: {
    error: (...args: unknown[]) => logErrorMock(...args),
    warn: (...args: unknown[]) => logWarnMock(...args),
    info: vi.fn(),
  },
}));

vi.mock("@/lib/profiles", () => ({
  resolveUserChainWallet: (...args: unknown[]) => resolveUserChainWalletMock(...args),
}));

vi.mock("@/lib/circle", () => ({
  circleWalletProvider: {},
  listUserCircleWallets: (...args: unknown[]) => listUserCircleWalletsMock(...args),
}));

vi.mock("@/lib/services", () => ({
  usdcReader: vi.fn(() => ({})),
}));

vi.mock("@/lib/wallet-balance-cache", () => ({
  getWalletBalanceSnapshot: vi.fn(() => null),
}));

vi.mock("@/lib/wallets", () => ({
  LegacyScaWalletError: class LegacyScaWalletError extends Error {},
  walletResponseFor: (...args: unknown[]) => walletResponseForMock(...args),
}));

vi.mock("@/lib/base-balances", () => ({
  readBasePortfolioBalances: (...args: unknown[]) => readBasePortfolioMock(...args),
}));

vi.mock("@/lib/tokenized-stock-feed", () => ({
  getCachedEthUsdPrice: () => ethPriceMock(),
}));

import { GET } from "./route";
import { clearWalletRouteSyncCacheForTests } from "@/lib/wallet-route-sync";
import { resetSolProvisionCooldownForTests } from "@/lib/wallet-solana-provision";
import { UpstreamError } from "@/lib/upstream";

const req = (mode?: "mainnet" | "testnet") =>
  new Request("https://fazer.pro/api/wallet", {
    headers: mode ? { "x-fazer-network-mode": mode } : {},
  });

describe("/api/wallet route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearWalletRouteSyncCacheForTests();
    resetSolProvisionCooldownForTests();
    selectRows.length = 0;
    isCircleConfiguredMock.mockReturnValue(false);
    requireUserAllowingSetupMock.mockResolvedValue({ id: "user-1" });
    listUserCircleWalletsMock.mockResolvedValue({});
  });

  it("returns a null unconfigured mainnet wallet without provisioning when no row exists", async () => {
    const res = await GET(req("mainnet"));

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      wallet: null,
      unconfigured: true,
      networkMode: "mainnet",
    });
    expect(walletResponseForMock).not.toHaveBeenCalled();
    expect(resolveUserChainWalletMock).not.toHaveBeenCalled();
    expect(logErrorMock).not.toHaveBeenCalled();
  });

  it("returns an existing mainnet row as unconfigured without provisioning", async () => {
    selectRows.push([{ address: "0x1111111111111111111111111111111111111111" }]);

    const res = await GET(req("mainnet"));

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.wallet).toMatchObject({
      address: "0x1111111111111111111111111111111111111111",
      blockchain: "BASE",
      networkMode: "mainnet",
      solanaStatus: "unavailable",
      unconfigured: true,
    });
    expect(walletResponseForMock).not.toHaveBeenCalled();
    expect(resolveUserChainWalletMock).not.toHaveBeenCalled();
    expect(logErrorMock).not.toHaveBeenCalled();
  });

  it("mainnet skips Circle chain-wallet fan-out and hydrates Base ETH portfolio fields", async () => {
    isCircleConfiguredMock.mockReturnValue(true);
    walletResponseForMock.mockResolvedValue({
      wallet: {
        address: "0x4444444444444444444444444444444444444444",
        blockchain: "BASE",
        networkMode: "mainnet",
        balance: "25",
        balanceReadAt: 5,
      },
    });
    readBasePortfolioMock.mockResolvedValue({
      usdc: "25",
      usdcNumber: 25,
      eth: "0.5",
      ethNumber: 0.5,
      stocks: {},
      fetchedAt: 1,
    });
    ethPriceMock.mockResolvedValue(3000);

    const res = await GET(req("mainnet"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.wallet).toMatchObject({
      address: "0x4444444444444444444444444444444444444444",
      balance: "25",
      solanaStatus: "unavailable",
      ethBalance: "0.5",
      ethPrice: 3000,
      ethUsdValue: 1500,
    });
    expect(listUserCircleWalletsMock).not.toHaveBeenCalled();
    expect(resolveUserChainWalletMock).not.toHaveBeenCalled();
    expect(logErrorMock).not.toHaveBeenCalled();
  });

  it("mainnet degrades ETH enrichment to absent fields instead of failing the wallet", async () => {
    isCircleConfiguredMock.mockReturnValue(true);
    walletResponseForMock.mockResolvedValue({
      wallet: {
        address: "0x4444444444444444444444444444444444444444",
        blockchain: "BASE",
        networkMode: "mainnet",
        balance: "25",
        balanceReadAt: 5,
      },
    });
    readBasePortfolioMock.mockRejectedValue(new Error("base rpc down"));
    ethPriceMock.mockResolvedValue(3000);

    const res = await GET(req("mainnet"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.wallet.balance).toBe("25");
    expect(body.wallet.ethBalance).toBeUndefined();
    expect(body.wallet.ethUsdValue).toBeUndefined();
    expect(logErrorMock).not.toHaveBeenCalled();
  });

  it("degrades SOL provisioning to pending and cools down repeated provision attempts", async () => {
    isCircleConfiguredMock.mockReturnValue(true);
    walletResponseForMock.mockResolvedValue({
      wallet: {
        address: "0x2222222222222222222222222222222222222222",
        blockchain: "ARC-TESTNET",
        networkMode: "testnet",
        balance: "12.5",
        balanceReadAt: 123,
      },
    });
    resolveUserChainWalletMock.mockRejectedValue(new Error("circle timeout"));

    const first = await GET(req("testnet"));
    expect(first.status).toBe(200);
    const firstBody = await first.json();
    expect(firstBody.wallet).toMatchObject({
      address: "0x2222222222222222222222222222222222222222",
      solanaStatus: "pending",
    });
    expect(resolveUserChainWalletMock).toHaveBeenCalledTimes(1);
    expect(logWarnMock).toHaveBeenCalledWith(
      "SOL-DEVNET wallet provisioning failed",
      expect.objectContaining({ userId: "user-1", error: "circle timeout" }),
    );

    const second = await GET(req("testnet"));
    expect(second.status).toBe(200);
    expect(resolveUserChainWalletMock).toHaveBeenCalledTimes(1);
    expect(logErrorMock).not.toHaveBeenCalled();
  });

  it("enables fail-open validation and single-chain degradation so ARC-TESTNET failure returns 200 with healthy chains", async () => {
    isCircleConfiguredMock.mockReturnValue(true);
    walletResponseForMock.mockResolvedValue({
      wallet: {
        address: "0x2222222222222222222222222222222222222222",
        blockchain: "ARC-TESTNET",
        networkMode: "testnet",
        balance: "0",
        balanceReadAt: 0,
        stale: true,
        source: "cache",
      },
    });
    resolveUserChainWalletMock.mockResolvedValue({ address: "SolanaTestAddress11111111111111111111111111" });
    listUserCircleWalletsMock.mockResolvedValue({
      "BASE-SEPOLIA": { id: "w-base", address: "0x3333333333333333333333333333333333333333" },
    });

    const res = await GET(req("testnet"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.wallet).toMatchObject({
      address: "0x2222222222222222222222222222222222222222",
      stale: true,
      source: "cache",
      solanaStatus: "ready",
      solanaAddress: "SolanaTestAddress11111111111111111111111111",
      evmChainAddress: "0x3333333333333333333333333333333333333333",
    });
    expect(walletResponseForMock).toHaveBeenCalledWith(
      expect.anything(),
      "user-1",
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        networkMode: "testnet",
        failOpenValidationOnUpstreamError: true,
        degradeOnBalanceError: true,
      }),
    );
    expect(logErrorMock).not.toHaveBeenCalled();
  });

  it("logs unwrapped cause, httpStatus, and host without secrets when wallet sync genuinely fails", async () => {
    isCircleConfiguredMock.mockReturnValue(true);
    const rootCause = Object.assign(new Error("Circle API rejected request"), {
      response: { status: 401, data: { code: 401001, message: "Invalid API key" } },
      config: { url: "https://api.circle.com/v1/w3s/wallets?token=SECRET_TOKEN" },
    });
    walletResponseForMock.mockRejectedValue(new UpstreamError("the wallet service", { cause: rootCause }));

    const res = await GET(req("testnet"));
    expect(res.status).toBe(503);
    expect(logErrorMock).toHaveBeenCalledWith(
      "[wallet-sync] failed",
      expect.objectContaining({
        chain: "ARC-TESTNET",
        mode: "testnet",
        status: 503,
        cause: "Circle API rejected request",
        httpStatus: 401,
        providerCode: "401001",
        host: "api.circle.com",
      }),
    );
    expect(JSON.stringify(logErrorMock.mock.calls)).not.toContain("SECRET_TOKEN");
  });
});

describe("/api/wallet force refresh rate limit", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearWalletRouteSyncCacheForTests();
    resetSolProvisionCooldownForTests();
    selectRows.length = 0;
    isCircleConfiguredMock.mockReturnValue(false);
    requireUserAllowingSetupMock.mockResolvedValue({ id: "user-1" });
    listUserCircleWalletsMock.mockResolvedValue({});
  });

  it("applies the tighter wallet-force limit when force=1", async () => {
    selectRows.push([{ address: "0x1111111111111111111111111111111111111111" }]);
    const res = await GET(new Request("https://fazer.pro/api/wallet?force=1"));
    expect(res.status).toBe(200);
    expect(limitRequestMock).toHaveBeenCalledWith("wallet-force:user-1", 8);
  });

  it("applies the tighter wallet-force limit when fresh=1", async () => {
    selectRows.push([{ address: "0x1111111111111111111111111111111111111111" }]);
    const res = await GET(new Request("https://fazer.pro/api/wallet?fresh=1"));
    expect(res.status).toBe(200);
    expect(limitRequestMock).toHaveBeenCalledWith("wallet-force:user-1", 8);
  });

  it("does not apply the force limit on plain reads", async () => {
    selectRows.push([{ address: "0x1111111111111111111111111111111111111111" }]);
    const res = await GET(new Request("https://fazer.pro/api/wallet"));
    expect(res.status).toBe(200);
    expect(limitRequestMock).not.toHaveBeenCalledWith("wallet-force:user-1", 8);
    expect(limitRequestMock).toHaveBeenCalledWith("wallet:user-1", 60);
  });
});
