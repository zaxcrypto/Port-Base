import { beforeEach, describe, expect, it, vi } from "vitest";
import { wallets } from "@/db/schema";

/**
 * F-02 regression suite: the account-deletion balance guard must fail closed on every
 * Base Mainnet surface (CDP USDC, native ETH, B20 stocks, Morpho) instead of only
 * checking the Circle wallet chains.
 */

const state = vi.hoisted(() => ({
  walletRows: [] as Array<{ address: string }>,
  paymentRows: [] as Array<{ amountUnits: bigint }>,
  multicallQueue: [] as Array<readonly unknown[] | Error>,
  multicallError: null as Error | null,
  morphoError: null as Error | null,
  morpho: {
    vaultShares: [] as Array<{ address: string; name: string; shares: bigint }>,
    positions: [] as Array<{ marketId: string; symbol: string; supplyShares: bigint; borrowShares: bigint; collateral: bigint }>,
  },
  catalog: [] as Array<{
    symbol: string;
    bareSymbol: string;
    name: string;
    contractAddress: string;
    decimals: number;
    navPrice: number | null;
  }>,
  ethPrice: 3_000,
  multicallCalls: 0,
}));

vi.mock("@/db/client", () => ({
  db: () => ({
    select: () => ({
      from: (table: unknown) => ({
        where: () => {
          const rows = table === wallets ? state.walletRows : state.paymentRows;
          const query = Promise.resolve(rows) as Promise<typeof rows> & {
            limit: (n: number) => Promise<typeof rows>;
          };
          query.limit = async (n: number) => rows.slice(0, n);
          return query;
        },
      }),
    }),
  }),
}));
vi.mock("@/lib/circle", () => ({
  circleWalletProvider: vi.fn(),
  listUserCircleWallets: vi.fn(async () => ({})),
}));
vi.mock("@/lib/cctp", () => ({
  cctpChainsForMode: () => ({}),
  circleBlockchainForCctp: () => "BASE",
  readChainBalances: vi.fn(async () => ({ usdc: 0, gas: 0 })),
}));
vi.mock("@/lib/gateway", () => ({
  buildUserGatewayBalanceSources: vi.fn(() => []),
  fetchGatewayBalances: vi.fn(async () => ({ totalAvailableUsdc: 0 })),
}));
vi.mock("@/lib/cdp", () => ({
  isCdpConfigured: () => true,
  getOrCreateCdpSmartAccount: vi.fn(),
  getBaseMainnetClient: () => ({
    multicall: ({ contracts }: { contracts: unknown[] }) => {
      state.multicallCalls += 1;
      if (state.multicallError) return Promise.reject(state.multicallError);
      const queued = state.multicallQueue.shift();
      if (queued instanceof Error) return Promise.reject(queued);
      if (queued) return Promise.resolve(queued);
      return Promise.resolve(contracts.map(() => 0n));
    },
  }),
}));
vi.mock("@/lib/morpho-base", () => ({
  readBaseMorphoDeletionExposure: vi.fn(async () => {
    if (state.morphoError) throw state.morphoError;
    return state.morpho;
  }),
}));
vi.mock("@/lib/spend-pricing", () => ({
  PriceUnavailableError: class PriceUnavailableError extends Error {},
  envelopeUnitPriceUsd: vi.fn(async () => {
    if (state.ethPrice <= 0) throw new Error("no ETH price");
    return state.ethPrice;
  }),
}));
vi.mock("@/lib/tokenized-stock-catalog-server", () => ({
  getTokenizedStockCatalog: vi.fn(async () => state.catalog),
}));

import {
  BalanceVerificationUnavailableError,
  checkAccountBalanceForDeletion,
} from "./account-balance-check";

const WALLET = "0x1111111111111111111111111111111111111111";
const STOCK = {
  symbol: "SPCXc",
  bareSymbol: "SPCX",
  name: "SpaceX",
  contractAddress: "0xB200000000000000000000000000000000000001",
  decimals: 8,
};

beforeEach(() => {
  state.walletRows = [{ address: WALLET }];
  state.paymentRows = [];
  state.multicallQueue = [];
  state.multicallError = null;
  state.morphoError = null;
  state.morpho = { vaultShares: [], positions: [] };
  state.catalog = [];
  state.ethPrice = 3_000;
  state.multicallCalls = 0;
});

describe("checkAccountBalanceForDeletion Base exposure (F-02)", () => {
  it("allows deletion when Circle, Base and Morpho are all clear", async () => {
    const check = await checkAccountBalanceForDeletion("user-1");
    expect(check.canDelete).toBe(true);
    expect(check.hasActiveMorpho).toBe(false);
    expect(check.hasUnpricedAssets).toBe(false);
    // The fail-closed Base read still ran even with no Circle wallet balances.
    expect(state.multicallCalls).toBeGreaterThanOrEqual(1);
  });

  it("blocks on CDP Base USDC the Circle scan never covered", async () => {
    state.multicallQueue = [[5_000_000n, 0n]];
    const check = await checkAccountBalanceForDeletion("user-1");
    expect(check.canDelete).toBe(false);
    expect(check.items.find((item) => item.id === "mainnet:base:cdp-usdc")?.usdc).toBe(5);
  });

  it("blocks on native ETH and prices it with the live USD quote", async () => {
    state.multicallQueue = [[0n, 10n ** 17n]];
    const check = await checkAccountBalanceForDeletion("user-1");
    expect(check.canDelete).toBe(false);
    const eth = check.items.find((item) => item.id === "mainnet:base:eth");
    expect(eth?.usdc).toBeCloseTo(300, 3);
  });

  it("fails closed when the ETH price lookup fails", async () => {
    state.multicallQueue = [[0n, 10n ** 17n]];
    state.ethPrice = 0;
    await expect(checkAccountBalanceForDeletion("user-1")).rejects.toBeInstanceOf(
      BalanceVerificationUnavailableError,
    );
  });

  it("blocks on a priced B20 stock balance", async () => {
    state.catalog = [{ ...STOCK, navPrice: 147.84 }];
    state.multicallQueue = [[0n, 0n], [200000000n]];
    const check = await checkAccountBalanceForDeletion("user-1");
    expect(check.canDelete).toBe(false);
    expect(check.hasUnpricedAssets).toBe(false);
    const stock = check.items.find((item) => item.id === "mainnet:base:stock:SPCXc");
    expect(stock?.usdc).toBeCloseTo(295.68, 2);
  });

  it("blocks on an unpriced B20 stock instead of treating it as $0", async () => {
    state.catalog = [{ ...STOCK, navPrice: null }];
    state.multicallQueue = [[0n, 0n], [200000000n]];
    const check = await checkAccountBalanceForDeletion("user-1");
    expect(check.canDelete).toBe(false);
    expect(check.hasUnpricedAssets).toBe(true);
  });

  it("fails closed when the stock balance multicall fails", async () => {
    state.catalog = [{ ...STOCK, navPrice: 147.84 }];
    state.multicallQueue = [[0n, 0n], new Error("rpc down")];
    await expect(checkAccountBalanceForDeletion("user-1")).rejects.toBeInstanceOf(
      BalanceVerificationUnavailableError,
    );
  });

  it("blocks on MetaMorpho vault shares", async () => {
    state.morpho.vaultShares = [
      { address: "0xeE8F4eC5672F09119b96Ab6fB59C27E1b7e44b61", name: "Gauntlet USDC Prime", shares: 10n },
    ];
    const check = await checkAccountBalanceForDeletion("user-1");
    expect(check.canDelete).toBe(false);
    expect(check.hasActiveMorpho).toBe(true);
  });

  it("blocks on an open Morpho Blue position", async () => {
    state.morpho.positions = [
      { marketId: "0xabc", symbol: "NVDAc", supplyShares: 0n, borrowShares: 1n, collateral: 5n },
    ];
    const check = await checkAccountBalanceForDeletion("user-1");
    expect(check.canDelete).toBe(false);
    expect(check.hasActiveMorpho).toBe(true);
  });

  it("fails closed when the Morpho read throws", async () => {
    state.morphoError = new Error("morpho rpc down");
    await expect(checkAccountBalanceForDeletion("user-1")).rejects.toBeInstanceOf(
      BalanceVerificationUnavailableError,
    );
  });

  it("fails closed when the Base USDC/ETH multicall fails", async () => {
    state.multicallError = new Error("base rpc down");
    await expect(checkAccountBalanceForDeletion("user-1")).rejects.toBeInstanceOf(
      BalanceVerificationUnavailableError,
    );
  });
});
