import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { fazerTransfers, payments, users, wallets } from "@/db/schema";
import { insertPendingCryptoTransfer } from "./crypto-transfers";
import { describeDb, freshDatabase } from "@/db/testing";

/**
 * Regression coverage for the production outage where every swap failed with
 * "This swap did not go through": the execution-gate row insert silently violated
 * payments-table check constraints, the failure was swallowed, and the empty result
 * was misread as an idempotency conflict. These tests insert the exact row shapes the
 * swap execute route and the asset-send flows write, against real Postgres constraints.
 */
describeDb("swap execution gate row shapes", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    t = await freshDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });

  let n = 0;
  async function account() {
    const id = randomUUID();
    const address = `0x${(++n).toString(16).padStart(40, "0")}`;
    await t.db.insert(users).values({ id, name: "swapper", email: `${id}@example.com` });
    await t.db.insert(wallets).values({ userId: id, circleWalletId: randomUUID(), circleIdempotencyKey: randomUUID(), address });
    return id;
  }

  /** Exact copy of the gate row insert in app/api/swap/execute/route.ts. */
  const gateRow = (p: { senderUserId: string; idempotencyKey: string; sellSymbol: string; tokenAddress: string; tokenDecimals: number; sellAmount: string; amountUnits: bigint }) => ({
    senderUserId: p.senderUserId,
    networkMode: "mainnet" as const,
    idempotencyKey: p.idempotencyKey,
    requestFingerprint: `swap:${p.sellSymbol}:USDC:${p.sellAmount}:gate`,
    recipientPlatform: "x" as const,
    recipientAccountId: p.senderUserId,
    recipientHandle: "self",
    recipientUserId: p.senderUserId,
    route: "direct" as const,
    status: "pending" as const,
    tokenAddress: p.tokenAddress.toLowerCase(),
    tokenSymbol: p.sellSymbol,
    tokenDecimals: p.tokenDecimals,
    buyToken: "USDC",
    amountUnits: p.amountUnits,
  });

  it("accepts the exact SPACEX-sell gate row shape that failed in production", async () => {
    const sender = await account();
    const inserted = await t.db
      .insert(payments)
      .values(gateRow({
        senderUserId: sender,
        idempotencyKey: randomUUID(),
        sellSymbol: "SPACEX",
        tokenAddress: "0xb2000000000000000000007b9fcbd005511aCBd5",
        tokenDecimals: 8,
        sellAmount: "0.000755",
        amountUnits: 75_500n,
      }))
      .onConflictDoNothing()
      .returning({ id: payments.id });
    expect(inserted.length).toBe(1);
  });

  it("accepts the USDC-sell gate row shape", async () => {
    const sender = await account();
    const inserted = await t.db
      .insert(payments)
      .values(gateRow({
        senderUserId: sender,
        idempotencyKey: randomUUID(),
        sellSymbol: "USDC",
        tokenAddress: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        tokenDecimals: 6,
        sellAmount: "1.5",
        amountUnits: 1_500_000n,
      }))
      .onConflictDoNothing()
      .returning({ id: payments.id });
    expect(inserted.length).toBe(1);
  });

  it("a genuine idempotency conflict inserts nothing and throws nothing", async () => {
    const sender = await account();
    const key = randomUUID();
    const row = gateRow({ senderUserId: sender, idempotencyKey: key, sellSymbol: "SPACEX", tokenAddress: "0xb2000000000000000000007b9fcbd005511aCBd5", tokenDecimals: 8, sellAmount: "0.001", amountUnits: 100_000n });
    await t.db.insert(payments).values(row).onConflictDoNothing();
    const dupe = await t.db
      .insert(payments)
      .values({ ...row, id: randomUUID() })
      .onConflictDoNothing()
      .returning({ id: payments.id });
    expect(dupe.length).toBe(0);
  });

  it("an empty token address violates the format constraint (the null-contract stock hazard)", async () => {
    const sender = await account();
    await expect(
      t.db.insert(payments).values(gateRow({ senderUserId: sender, idempotencyKey: randomUUID(), sellSymbol: "COIN", tokenAddress: "", tokenDecimals: 8, sellAmount: "0.001", amountUnits: 100_000n })),
    ).rejects.toThrow();
  });

  it("escrow rows still reject non-numeric recipient account ids", async () => {
    const sender = await account();
    await expect(
      t.db.insert(payments).values({
        ...gateRow({ senderUserId: sender, idempotencyKey: randomUUID(), sellSymbol: "USDC", tokenAddress: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", tokenDecimals: 6, sellAmount: "1", amountUnits: 1_000_000n }),
        route: "escrow",
        buyToken: null,
      }),
    ).rejects.toThrow();
  });

  it("direct rows accept non-numeric recipient account ids only when recipient_user_id is set", async () => {
    const sender = await account();
    // payments_direct_shape: a direct row must name a Fazer recipient. The gate row already
    // sets recipientUserId, so a non-numeric recipientAccountId is accepted alongside it.
    const inserted = await t.db
      .insert(payments)
      .values({
        ...gateRow({ senderUserId: sender, idempotencyKey: randomUUID(), sellSymbol: "USDC", tokenAddress: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", tokenDecimals: 6, sellAmount: "1", amountUnits: 1_000_000n }),
        recipientAccountId: `0x${"cd".repeat(20)}`,
        buyToken: null,
      })
      .onConflictDoNothing()
      .returning({ id: payments.id });
    expect(inserted.length).toBe(1);

    // Without a Fazer recipient the same row violates payments_direct_shape - external
    // sends must never be payments rows, which is why they record to crypto_transfers.
    await expect(
      t.db.insert(payments).values({
        ...gateRow({ senderUserId: sender, idempotencyKey: randomUUID(), sellSymbol: "USDC", tokenAddress: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", tokenDecimals: 6, sellAmount: "1", amountUnits: 1_000_000n }),
        recipientAccountId: `0x${"cd".repeat(20)}`,
        recipientUserId: null,
        buyToken: null,
      }),
    ).rejects.toThrow();
  });

  it("asset-send receipt shapes insert into crypto_transfers and fazer_transfers with token metadata", async () => {
    const sender = await account();
    // Mirrors insertPendingCryptoTransfer as called by base-asset-send for an external SPACEX send.
    const crypto = await insertPendingCryptoTransfer(t.db, {
      userId: sender,
      idempotencyKey: randomUUID(),
      chain: "base",
      fromAddress: `0x${"ab".repeat(20)}`,
      toAddress: `0x${"ef".repeat(20)}`,
      amountUnits: 50_025n,
      recipientUnits: 50_000n,
      walletDebitUnits: 50_025n,
      feeUnits: 25n,
      platformFeeUnits: 25n,
      feeMode: "sponsored",
      tokenSymbol: "SPACEX",
      tokenDecimals: 8,
      networkMode: "mainnet",
    });
    expect(crypto === "duplicate").toBe(false);

    const recipient = await account();
    // Exact mirror of the fazerTransfers insert in base-asset-send.ts.
    const fazer = await t.db
      .insert(fazerTransfers)
      .values({
        senderUserId: sender,
        recipientUserId: recipient,
        networkMode: "mainnet",
        recipientUsername: "swapper",
        idempotencyKey: randomUUID(),
        chain: "base",
        senderAddress: `0x${"ab".repeat(20)}`,
        recipientAddress: `0x${"ef".repeat(20)}`,
        amountUnits: 50_025n,
        recipientUnits: 50_000n,
        walletDebitUnits: 50_025n,
        feeUnits: 25n,
        platformFeeUnits: 25n,
        feeMode: "sponsored",
        tokenSymbol: "SPACEX",
        tokenDecimals: 8,
        status: "pending",
      })
      .onConflictDoNothing()
      .returning({ id: fazerTransfers.id });
    expect(fazer.length).toBe(1);
  });
});
