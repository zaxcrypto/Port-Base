import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { bridgeTransfers, users, wallets } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import type { Database } from "@/db/client";

let testDb: Database;
const session = vi.hoisted(() => ({id:""}));
vi.mock("@/lib/session", () => ({ requireUser: async () => session }));
vi.mock("@/lib/app-lock", () => ({ requireAppLockReadAccess: async () => null }));
vi.mock("@/lib/rate-limit", () => ({ limitRequest: async () => null }));

const iris = vi.hoisted(() => ({
  fetchIrisV2Message: vi.fn(),
  getBridgeGasQuote: vi.fn(),
  reattestCctpV2Attestation: vi.fn(),
  nativeGasToUsdCents: vi.fn(async () => 1),
}));
const relayEvm = vi.hoisted(() => vi.fn());
const findMintHash = vi.hoisted(() => vi.fn());
const relaySolana = vi.hoisted(() => vi.fn());
const alerts = vi.hoisted(() => vi.fn(async () => {}));

vi.mock("@/db/client", async (orig) => {
  const real = await orig<typeof import("@/db/client")>();
  return { ...real, db: () => testDb };
});
vi.mock("@/lib/cctp", async (orig) => {
  const real = await orig<typeof import("@/lib/cctp")>();
  return {
    ...real,
    fetchIrisV2Message: iris.fetchIrisV2Message,
    getBridgeGasQuote: iris.getBridgeGasQuote,
    reattestCctpV2Attestation: iris.reattestCctpV2Attestation,
    nativeGasToUsdCents: iris.nativeGasToUsdCents,
  };
});
vi.mock("@/lib/bridge-relay", () => ({
  relayMintOnDestination: relayEvm,
  findCctpMintTxHash: findMintHash,
}));
vi.mock("@/lib/solana-cctp", async (orig) => ({
  ...(await orig<typeof import("@/lib/solana-cctp")>()),
  relayMintOnSolanaDestination: relaySolana,
}));
vi.mock("@/lib/alerts", () => ({ sendAlerts: alerts }));
vi.mock("@/lib/wallet-events", () => ({ emitWalletBalanceEvent: () => {} }));
vi.mock("@/lib/notifications", () => ({ notifySafe: async () => {} }));

import { reconcileBridgeTransfer } from "./bridge-reconcile";
import { sweepPendingBridgeMints } from "./bridge-sweeper";

describeDb("bridge sweeper, forwarded rows", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    t = await freshDatabase();
    testDb = t.db;
  });
  afterAll(async () => {
    await t?.drop();
  });
  beforeEach(async () => {
    vi.clearAllMocks();
    await t.db.delete(bridgeTransfers);
    iris.getBridgeGasQuote.mockResolvedValue({
      relayerHasGas: true,
      relayerBalanceWei: "1000000000000000000",
      relayerBalanceUsd: 10,
      estimatedGasWei: "1000000000000",
      estimatedFeeUsd: 0.01,
    });
  });

  let n = 0;
  async function insertForwarded(overrides: Partial<typeof bridgeTransfers.$inferInsert> = {}) {
    const userId = randomUUID();
    await t.db.insert(users).values({ id: userId, name: `f${++n}`, email: `${userId}@e.com` });
    await t.db.insert(wallets).values({
      userId,
      circleWalletId: randomUUID(),
      circleIdempotencyKey: randomUUID(),
      address: `0x${n.toString(16).padStart(40, "0")}`,
    });
    const burnTxHash = `0x${(++n).toString(16).padStart(64, "0")}`;
    const [row] = await t.db
      .insert(bridgeTransfers)
      .values({
        userId,
        burnTxHash,
        sourceChain: "base",
        destChain: "optimism",
        amountUnits: 5_000_000n,
        recipient: "0x2222222222222222222222222222222222222222",
        isManualClaim: false,
        forwarded: true,
        reservedGasWei: 0n,
        status: "burned",
        createdAt: new Date(),
        ...overrides,
      })
      .returning();
    return row;
  }

  const completeMsg = {
    status: "complete",
    message: `0x${"00".repeat(400)}`,
    attestation: `0x${ "aa".repeat(100)}`,
    eventNonce: "1",
  };

  it.each(["accepted","rejected","timeout"])("defers old burns on %s and then mints once", async outcome => {
    const now = Date.now();
    vi.useFakeTimers({toFake:["Date"]});
    try {
      vi.setSystemTime(now);
      const row = await insertForwarded({createdAt:new Date(now - 25 * 3600000)});
      iris.fetchIrisV2Message.mockResolvedValue({status:"pending",eventNonce:"123"});
      if (outcome === "timeout") iris.reattestCctpV2Attestation.mockRejectedValueOnce(Error("private provider payload"));
      else iris.reattestCctpV2Attestation.mockResolvedValueOnce(outcome === "accepted");
      session.id = row.userId;
      const { POST } = await import("@/app/api/bridge/history/mint/route");
      const response = await POST(new Request("http://localhost/api/bridge/history/mint",{
        method:"POST",headers:{"x-fazer-network-mode":row.networkMode,"content-type":"application/json"},
        body:JSON.stringify({burnTxHash:row.burnTxHash})
      }));
      expect(await response.json()).toMatchObject({status:"pending",accepted:outcome === "accepted",
        message:outcome === "accepted" ? "Circle attestation is being refreshed. Try again in a few moments." : "Circle refresh unavailable. Try again shortly."});
      if (outcome === "timeout") iris.reattestCctpV2Attestation.mockRejectedValueOnce(Error("provider timeout"));
      else iris.reattestCctpV2Attestation.mockResolvedValueOnce(outcome === "accepted");
      expect((await sweepPendingBridgeMints(row.networkMode)).pending).toBe(1);
      const [pending] = await testDb.select().from(bridgeTransfers).where(eq(bridgeTransfers.id,row.id));
      const delay = outcome === "accepted" ? 600000 : 120000;
      expect(pending.nextAttemptAt?.getTime()).toBe(now + delay);
      expect(pending.errorMessage).toBe(outcome === "accepted" ? null : "Circle refresh unavailable. Try again shortly.");
      vi.setSystemTime(now + delay - 1);
      expect((await sweepPendingBridgeMints(row.networkMode)).checked).toBe(0);
      vi.setSystemTime(now + delay);
      iris.fetchIrisV2Message.mockResolvedValue({...completeMsg,destinationMintTxHash:"0x"+"aa".repeat(32)});
      expect((await sweepPendingBridgeMints(row.networkMode)).minted).toBe(1);
      expect((await sweepPendingBridgeMints(row.networkMode)).checked).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it("marks a forwarded row minted when Iris reports a forward mint hash", async () => {
    const row = await insertForwarded();
    iris.fetchIrisV2Message.mockResolvedValue({
      ...completeMsg,
      forwardState: "COMPLETE",
      destinationMintTxHash: `0x${"ff".repeat(32)}`,
    });
    const res = await sweepPendingBridgeMints();
    expect(res.minted).toBe(1);
    const after = await t.db.query.bridgeTransfers.findFirst({
      where: eq(bridgeTransfers.burnTxHash, row.burnTxHash),
    });
    expect(after?.status).toBe("minted");
    expect(after?.mintTxHash).toBe(`0x${"ff".repeat(32)}`);
    expect(relayEvm).not.toHaveBeenCalled();
  });

  it("keeps a forwarded row pending while Circle is still forwarding", async () => {
    const row = await insertForwarded();
    iris.fetchIrisV2Message.mockResolvedValue({ ...completeMsg, forwardState: "PENDING" });
    const res = await sweepPendingBridgeMints();
    expect(res.pending).toBe(1);
    expect(relayEvm).not.toHaveBeenCalled();
    const after = await t.db.query.bridgeTransfers.findFirst({
      where: eq(bridgeTransfers.burnTxHash, row.burnTxHash),
    });
    expect(after?.status).toBe("burned");
  });

  it("relays the mint itself when forwarding reports FAILED", async () => {
    const row = await insertForwarded();
    iris.fetchIrisV2Message.mockResolvedValue({ ...completeMsg, forwardState: "FAILED" });
    relayEvm.mockResolvedValue({ txHash: `0x${"11".repeat(32)}`, costWei: 1n });
    const res = await sweepPendingBridgeMints();
    expect(res.minted).toBe(1);
    expect(relayEvm).toHaveBeenCalledOnce();
    expect(alerts).toHaveBeenCalled();
    const after = await t.db.query.bridgeTransfers.findFirst({
      where: eq(bridgeTransfers.burnTxHash, row.burnTxHash),
    });
    expect(after?.status).toBe("minted");
    expect(after?.mintTxHash).toBe(`0x${"11".repeat(32)}`);
  });

  it("falls back to the relayer when attestation is complete but no forward tx after 30 minutes", async () => {
    await insertForwarded({
      createdAt: new Date(Date.now() - 31 * 60_000),
    });
    iris.fetchIrisV2Message.mockResolvedValue({ ...completeMsg, forwardState: "PENDING" });
    relayEvm.mockResolvedValue({ txHash: `0x${"22".repeat(32)}`, costWei: 1n });
    const res = await sweepPendingBridgeMints();
    expect(res.minted).toBe(1);
    expect(relayEvm).toHaveBeenCalledOnce();
  });

  it("leaves a failed forward burned when the relayer has no gas (self-claim path)", async () => {
    const row = await insertForwarded();
    iris.fetchIrisV2Message.mockResolvedValue({ ...completeMsg, forwardState: "FAILED" });
    iris.getBridgeGasQuote.mockResolvedValue({
      relayerHasGas: false,
      relayerBalanceWei: "0",
      relayerBalanceUsd: 0,
      estimatedGasWei: "1000000000000",
      estimatedFeeUsd: 0.01,
    });
    const res = await sweepPendingBridgeMints();
    expect(res.pending).toBe(1);
    expect(relayEvm).not.toHaveBeenCalled();
    const after = await t.db.query.bridgeTransfers.findFirst({
      where: eq(bridgeTransfers.burnTxHash, row.burnTxHash),
    });
    expect(after?.status).toBe("burned");
  });

  it("treats a concurrent 'Nonce already used' relay result as minted", async () => {
    const row = await insertForwarded();
    iris.fetchIrisV2Message.mockResolvedValue({ ...completeMsg, forwardState: "FAILED" });
    relayEvm.mockResolvedValue({ txHash: null, alreadyMinted: true });
    const res = await sweepPendingBridgeMints();
    expect(res.minted).toBe(1);
    const after = await t.db.query.bridgeTransfers.findFirst({
      where: eq(bridgeTransfers.burnTxHash, row.burnTxHash),
    });
    expect(after?.status).toBe("minted");
  });

  it("reconciles a row wrongly marked 'failed' when Iris shows the destination mint", async () => {
    // Regression for the production bug: the SSE poll loop marked the row failed on a transient
    // DB error while Circle had already minted it (forwardState CONFIRMED).
    const row = await insertForwarded({ status: "failed" });
    const hash = `0x${"cc".repeat(32)}`;
    iris.fetchIrisV2Message.mockResolvedValue({
      ...completeMsg,
      forwardState: "CONFIRMED",
      destinationMintTxHash: hash,
    });
    const res = await reconcileBridgeTransfer(row);
    expect(res).toEqual({ minted: true, mintTxHash: hash });
    const after = await t.db.query.bridgeTransfers.findFirst({
      where: eq(bridgeTransfers.burnTxHash, row.burnTxHash),
    });
    expect(after?.status).toBe("minted");
    expect(after?.mintTxHash).toBe(hash);
  });

  it("the sweeper heals recent 'failed' rows instead of leaving them stuck", async () => {
    const row = await insertForwarded({ status: "failed" });
    const hash = `0x${"dd".repeat(32)}`;
    iris.fetchIrisV2Message.mockResolvedValue({ ...completeMsg, destinationMintTxHash: hash });
    const res = await sweepPendingBridgeMints();
    expect(res.minted).toBe(1);
    const after = await t.db.query.bridgeTransfers.findFirst({
      where: eq(bridgeTransfers.burnTxHash, row.burnTxHash),
    });
    expect(after?.status).toBe("minted");
  });

  it("reconciles a non-forwarded row whose nonce was already used on the destination", async () => {
    const row = await insertForwarded({ forwarded: false, status: "failed" });
    const hash = `0x${"ee".repeat(32)}`;
    iris.fetchIrisV2Message.mockResolvedValue(completeMsg);
    findMintHash.mockResolvedValue(hash);
    const res = await reconcileBridgeTransfer(row);
    expect(res).toEqual({ minted: true, mintTxHash: hash });
    const after = await t.db.query.bridgeTransfers.findFirst({
      where: eq(bridgeTransfers.burnTxHash, row.burnTxHash),
    });
    expect(after?.status).toBe("minted");
  });

  it("leaves a row unchanged when there is no evidence of a mint", async () => {
    const row = await insertForwarded({ status: "failed" });
    iris.fetchIrisV2Message.mockResolvedValue({ ...completeMsg, forwardState: "PENDING" });
    const res = await reconcileBridgeTransfer(row);
    expect(res).toEqual({ minted: false, mintTxHash: null });
    const after = await t.db.query.bridgeTransfers.findFirst({
      where: eq(bridgeTransfers.burnTxHash, row.burnTxHash),
    });
    expect(after?.status).toBe("failed");
  });
});
