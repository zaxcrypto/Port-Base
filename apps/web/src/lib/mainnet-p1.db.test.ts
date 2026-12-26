import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { describeDb, freshDatabase } from "@/db/testing";
import { sponsorSmartAccountGasFromRelayer } from "./cdp";
import { keccak256, parseTransaction, type Hex } from "viem";
import { smartAccountGasTopups, users, passkeys, verifications, bridgeTransfers } from "@/db/schema";
import { completePasskeyRecovery, cancelPasskeyRecovery, getPasskeyRecoveryStatus } from "./passkey-recovery";
import { sweepPendingBridgeMints } from "./bridge-sweeper";

let t: Awaited<ReturnType<typeof freshDatabase>>;
vi.mock("@/db/client", async original => ({ ...await original<typeof import("@/db/client")>(), db: () => t.db }));
vi.mock("@/lib/notifications", () => ({ notifySafe: vi.fn() }));
vi.mock("@/lib/wallet-events", () => ({ emitWalletBalanceEvent: vi.fn() }));
const rpc = vi.hoisted(() => ({
  getBalance: vi.fn(), getTransactionCount: vi.fn(), waitForTransactionReceipt: vi.fn(), sendRawTransaction: vi.fn(),
}));
vi.mock("@/lib/chain", async original => ({ ...await original<typeof import("./chain")>(), publicClientForMode: () => rpc }));
vi.mock("@/lib/rate-limit", () => ({ rateLimit: async () => ({ok:true}) }));
vi.mock("viem", async original => ({ ...await original<typeof import("viem")>(), createWalletClient: () => ({
  prepareTransactionRequest: async ({ to, value, nonce }: {to: Hex; value: bigint; nonce:number}) =>
    ({ chainId:8453, type:"eip1559", to, value, nonce, maxFeePerGas:100000000n, maxPriorityFeePerGas:10000n, gas:21000n }),
  sendRawTransaction: rpc.sendRawTransaction,
}) }));
const iris = vi.hoisted(() => vi.fn());
vi.mock("@/lib/cctp", async importOriginal => ({
  ...await importOriginal<typeof import("./cctp")>(), fetchIrisV2Message: iris,
}));

describeDb("P1 recovery and bridge serialization", () => {
  beforeAll(async () => { t = await freshDatabase(); });
  afterAll(async () => { await t?.drop(); });
  async function seed() {
    const userId = randomUUID();
    await t.db.insert(users).values({ id: userId, name: "Test", email: userId + "@example.com" });
    await t.db.insert(passkeys).values({ id: randomUUID(), userId, publicKey: "test", credentialID: randomUUID(), counter: 0, deviceType: "singleDevice", backedUp: false });
    await t.db.insert(verifications).values({ id: randomUUID(), identifier: "passkey-recovery:" + userId,
      value: JSON.stringify({ readyAt: new Date(Date.now()-5000), startedAt: new Date(Date.now()-180000000) }),
      expiresAt: new Date(Date.now()+600000) });
    return { userId, signedInAt: new Date(), newPin: "839204" };
  }
  it("rolls back consumption and passkey deletion on write failure", async () => {
    const p = await seed();
    await expect(completePasskeyRecovery(t.db, { ...p, onBeforePinWriteInTx: async () => { throw Error("abort"); } })).rejects.toThrow("abort");
    expect((await getPasskeyRecoveryStatus(t.db, p.userId)).ready).toBe(true);
    expect(await t.db.select().from(passkeys).where(eq(passkeys.userId, p.userId))).toHaveLength(1);
  });
  it("allows only one concurrent completion", async () => {
    const p = await seed();
    const outcomes = await Promise.all([completePasskeyRecovery(t.db, p), completePasskeyRecovery(t.db, p)]);
    expect(outcomes.filter(r => r.ok)).toHaveLength(1);
  });
  it("has one winner between cancel and complete", async () => {
    const p = await seed();
    const [cancel, complete] = await Promise.all([cancelPasskeyRecovery(t.db, p.userId), completePasskeyRecovery(t.db, p)]);
    expect(cancel.cancelled).toBe(!complete.ok);
    expect(await t.db.select().from(passkeys).where(eq(passkeys.userId, p.userId))).toHaveLength(cancel.cancelled ? 1 : 0);
  });
  it.each(["already known","nonce too low","replacement transaction underpriced","timeout"])("rechecks the committed hash after %s without a second transfer", async error => {
    const { userId } = await seed();
    const smartAccountAddress = ("0x" + randomUUID().replaceAll("-","") + "12345678") as Hex;
    const args = { userId, smartAccountAddress, reimbursementUnits:1n };
    vi.stubEnv("RELAYER_PRIVATE_KEY","0x" + "12".repeat(32));
    let nonce = 7;
    let credited = false;
    rpc.getTransactionCount.mockImplementation(async () => nonce);
    rpc.getBalance.mockImplementation(async ({address}) => address === smartAccountAddress && !credited ? 0n : 10n**18n);
    rpc.sendRawTransaction.mockClear().mockImplementation(async () => { nonce++; throw Error(error); });
    rpc.waitForTransactionReceipt.mockRejectedValueOnce(Error("offline")).mockImplementation(async ({hash}) => {
      credited = true;
      return { transactionHash:hash, status:"success" };
    });
    try {
      expect(await sponsorSmartAccountGasFromRelayer(args)).toBe(false);
      expect(rpc.sendRawTransaction).toHaveBeenCalledOnce();
      const raw = rpc.sendRawTransaction.mock.calls[0][0].serializedTransaction as Hex;
      expect(parseTransaction(raw)).toMatchObject({nonce:7,chainId:8453,value:60000000000000n});
      const rows = () => t.db.select().from(smartAccountGasTopups).where(eq(smartAccountGasTopups.userId,userId));
      expect((await rows())[0].txHash).toBe("pending:7:" + keccak256(raw));
      expect(await sponsorSmartAccountGasFromRelayer(args)).toBe(true);
      expect(rpc.sendRawTransaction).toHaveBeenCalledOnce();
      expect((await rows()).map(r=>r.txHash)).toEqual([keccak256(raw)]);
    } finally { vi.unstubAllEnvs(); }
  });
  it("rotates delayed burns past placeholders and revisits them after deferral", async () => {
    const { userId } = await seed();
    const rows = Array.from({length: 24}, (_, i) => ({
      userId, networkMode: "mainnet" as const, burnTxHash: i < 12 ? "pending:" + i : "0x" + i.toString(16).padStart(64, "0"),
      forwarded: true, sourceChain: "base", destChain: "arbitrum", amountUnits: 10000000n, recipient: "0x" + "a".repeat(40),
      createdAt: new Date(Date.now() - (i < 11 ? 1200000 : 60000) + i * 100),
      isManualClaim: i === 23,
    }));
    await t.db.insert(bridgeTransfers).values(rows);
    iris.mockImplementation(async (_domain, hash) => hash === rows[22].burnTxHash ? { destinationMintTxHash: "0x" + "e".repeat(64) } : null);
    expect(await sweepPendingBridgeMints()).toMatchObject({checked:10,minted:0});
    expect(await sweepPendingBridgeMints()).toMatchObject({checked:1,minted:1});
    const all = await t.db.select().from(bridgeTransfers);
    expect(all.filter(r => r.status === "failed")).toHaveLength(11);
    expect(all.filter(r => r.nextAttemptAt)).toHaveLength(10);
    expect(iris).toHaveBeenCalledTimes(11);
    await t.db.update(bridgeTransfers).set({ nextAttemptAt: new Date(0) }).where(eq(bridgeTransfers.burnTxHash, rows[12].burnTxHash));
    expect(await sweepPendingBridgeMints()).toMatchObject({checked:1,minted:0});
    expect(iris).toHaveBeenCalledTimes(12);
  });
});
