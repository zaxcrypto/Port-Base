import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { notifications, payments, users } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import { listScopedVaultHistory, resolveAssetFilter } from "./asset-activity";
import { canonicalTokenizedMarketForSymbol } from "./morpho-base";
import { pagedHistory } from "./payments";
import { getTokenizedStockCatalog } from "./tokenized-stock-catalog-server";

const USDC_ADDRESS = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";

/**
 * Asset-scoped history at the DB layer: a stock payment buried under 55 newer USDC payments is
 * still found on page 1 of `?asset=` history, and vault notifications scope by market id/name.
 */
describeDb("asset activity scoping", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    t = await freshDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });

  async function user() {
    const id = randomUUID();
    await t.db.insert(users).values({ id, name: "T", email: `${id}@example.com` });
    return id;
  }

  function paymentRow(userId: string, tokenSymbol: string, tokenAddress: string, createdAt: Date) {
    return {
      senderUserId: userId,
      idempotencyKey: randomUUID(),
      requestFingerprint: `fp:${randomUUID()}`,
      recipientAccountId: "0",
      recipientHandle: "someone",
      recipientUserId: userId,
      route: "direct",
      status: "completed",
      tokenAddress,
      tokenSymbol,
      amountUnits: 1_000_000n,
      createdAt,
    } as const;
  }

  it("finds an older stock payment beyond position 50 via ?asset= scoping, by symbol or contract", async () => {
    const entries = await getTokenizedStockCatalog();
    const nvda = entries.find((e) => e.symbol === "NVDAc");
    if (!nvda?.contractAddress) return; // catalog shifted - nothing to scope against
    const userId = await user();

    const old = new Date("2026-01-01T00:00:00.000Z");
    await t.db.insert(payments).values(paymentRow(userId, "NVDAc", nvda.contractAddress.toLowerCase(), old));
    // 55 newer USDC payments push the stock row past every unscoped page.
    for (let i = 0; i < 55; i += 1) {
      await t.db.insert(payments).values(paymentRow(userId, "USDC", USDC_ADDRESS, new Date(old.getTime() + (i + 1) * 60_000)));
    }

    const unscoped = await pagedHistory(t.db, userId, 1, 20, "mainnet");
    expect(unscoped.total).toBe(56);
    expect(unscoped.items.some((item) => item.kind === "payment" && item.row.tokenSymbol === "NVDAc")).toBe(false);

    for (const raw of ["NVDAc", nvda.contractAddress.toLowerCase()]) {
      const filter = resolveAssetFilter(entries, raw);
      const scoped = await pagedHistory(t.db, userId, 1, 20, "mainnet", filter);
      expect(scoped.total).toBe(1);
      const item = scoped.items[0];
      expect(item?.kind).toBe("payment");
      if (item?.kind === "payment") expect(item.row.tokenSymbol).toBe("NVDAc");
    }
  });

  it("scopes vault history by canonical market and short-circuits unsupported stocks", async () => {
    const entries = await getTokenizedStockCatalog();
    const nvdaMarket = canonicalTokenizedMarketForSymbol("NVDAc");
    const aaplMarket = canonicalTokenizedMarketForSymbol("AAPLc");
    if (!nvdaMarket || !aaplMarket) return;
    const userId = await user();

    const note = (action: string, txHash: string, meta: Record<string, unknown>) => ({
      userId,
      type: "payment" as const,
      title: "Vault",
      body: "Vault action",
      dedupeKey: `vault:${action}:${txHash}`,
      metadata: meta,
    });
    await t.db.insert(notifications).values([
      note("deposit", "0xaaaa1111", { vaultId: nvdaMarket.marketId, vaultName: "NVDA Collateral", amount: 5 }),
      note("borrow", "0xbbbb2222", { vaultId: aaplMarket.marketId, vaultName: "AAPL Collateral", amount: 7 }),
    ]);

    const nvdaFilter = resolveAssetFilter(entries, "NVDAc");
    const scoped = await listScopedVaultHistory(t.db, userId, { page: 1, limit: 20, filter: "all", assetFilter: nvdaFilter });
    expect(scoped.total).toBe(1);
    expect(scoped.items[0]?.vaultName).toBe("NVDA Collateral");

    // PLTRc is a primary with no canonical market: zero matching surface, empty without a query.
    const pltrFilter = resolveAssetFilter(entries, "PLTRc");
    const pltr = await listScopedVaultHistory(t.db, userId, { page: 1, limit: 20, filter: "all", assetFilter: pltrFilter });
    expect(pltr.total).toBe(0);
    expect(pltr.items).toEqual([]);

    // USDC sees every USDC-denominated vault row regardless of market.
    const usdc = await listScopedVaultHistory(t.db, userId, { page: 1, limit: 20, filter: "all", assetFilter: resolveAssetFilter(entries, "USDC") });
    expect(usdc.total).toBe(2);
  });
});
