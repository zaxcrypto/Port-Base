import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { circleRelayRailForMode } from "./circle";
import { eq } from "drizzle-orm";
import { describeDb, freshDatabase } from "@/db/testing";
import { sponsorSmartAccountGasFromRelayer } from "./cdp";
import { keccak256, parseTransaction, type Hex } from "viem";
import { gatewayMints, relayerDispatches, smartAccountGasTopups, users, passkeys, verifications, bridgeTransfers } from "@/db/schema";
import { completePasskeyRecovery, cancelPasskeyRecovery, getPasskeyRecoveryStatus } from "./passkey-recovery";
import { sweepPendingBridgeMints } from "./bridge-sweeper";

let t: Awaited<ReturnType<typeof freshDatabase>>;
vi.mock("@/lib/notifications", () => ({ notifySafe: vi.fn() }));
vi.mock("@/lib/wallet-events", () => ({ emitWalletBalanceEvent: vi.fn() }));
const rpc = vi.hoisted(() => ({
  getBalance: vi.fn(), getTransactionCount: vi.fn(), waitForTransactionReceipt: vi.fn(), sendRawTransaction: vi.fn(),
}));
vi.mock("@/lib/chain", async original => ({ ...await original<typeof import("./chain")>(), publicClientForMode: () => rpc }));
vi.mock("@/lib/rate-limit", () => ({ rateLimit: async () => ({ok:true}) }));
vi.mock("viem", async original => ({ ...await original<typeof import("viem")>(), createWalletClient: () => ({
  prepareTransactionRequest: async ({ to, data, value, nonce }: {to: Hex; data?:Hex; value: bigint; nonce:number}) =>
    ({ chainId:8453, type:"eip1559", to, data, value, nonce, maxFeePerGas:100000000n, maxPriorityFeePerGas:10000n, gas:21000n }),
  sendRawTransaction: rpc.sendRawTransaction,
}) }));
const iris = vi.hoisted(() => vi.fn());
vi.mock("@/lib/cctp", async importOriginal => ({
  ...await importOriginal<typeof import("./cctp")>(), fetchIrisV2Message: iris,
}));

describeDb("P1 recovery and bridge serialization", () => {
  beforeAll(async () => {
    t = await freshDatabase(2);
    // Route concurrent dynamic imports and static consumers through the same real db() singleton.
    vi.stubGlobal("__fazerDb", { db: t.db, pool: t.pool });
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    await t?.drop();
  });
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
    vi.stubEnv("RELAYER_PRIVATE_KEY","0x" + randomBytes(32).toString("hex"));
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
  async function scenario() {
    const {userId}=await seed();
    const target=("0x"+randomBytes(20).toString("hex")) as Hex;
    const args={userId,smartAccountAddress:target,reimbursementUnits:1n};
    const state={credited:false,nonce:42,nonces:[] as number[]};
    vi.stubEnv("RELAYER_PRIVATE_KEY","0x"+randomBytes(32).toString("hex"));
    rpc.getBalance.mockImplementation(async ({address})=> address===target && !state.credited ? 0n : 10n**18n);
    rpc.getTransactionCount.mockClear().mockImplementation(async()=>state.nonce);
    rpc.sendRawTransaction.mockClear().mockImplementation(async ({serializedTransaction})=>{
      await new Promise(resolve => setTimeout(resolve,35));
      state.nonces.push(parseTransaction(serializedTransaction).nonce!);
      state.nonce++;
      return keccak256(serializedTransaction);
    });
    rpc.waitForTransactionReceipt.mockImplementation(async ({hash})=>{state.credited=true;return {transactionHash:hash,status:"success"};});
    return {state,userId,target,topup:()=>sponsorSmartAccountGasFromRelayer(args),
      rows:()=>t.db.select().from(smartAccountGasTopups).where(eq(smartAccountGasTopups.userId,userId))};
  }

  it("serializes claim, refund and top-ups across a rate window with a two-connection pool", async () => {
    const {topup,target,state,rows}=await scenario();
    const rail=circleRelayRailForMode("mainnet");
    let release!:()=>void;
    const stalled=new Promise<void>(resolve=>{release=resolve;});
    rpc.getTransactionCount.mockImplementation(async()=>{await stalled;return state.nonce;});
    rpc.waitForTransactionReceipt.mockRejectedValue(Error("lost receipt"));
    const acquired=new Map<object,number>();
    let maxHoldMs=0;
    const take=(c:object)=>{acquired.set(c,performance.now());};
    const give=(_error:unknown,c:object)=>{
      const start=acquired.get(c);
      if(start!==undefined)maxHoldMs=Math.max(maxHoldMs,performance.now()-start);
      acquired.delete(c);
    };
    t.pool.on("acquire",take);
    t.pool.on("release",give);
    const clock=vi.spyOn(Date,"now");
    const boundary=Math.ceil(new Date().getTime()/30000)*30000;
    try {
      clock.mockReturnValue(boundary-1);
      const first=topup();
      await vi.waitFor(()=>expect(rpc.getTransactionCount).toHaveBeenCalled());
      clock.mockReturnValue(boundary+1);
      const jobs=Promise.all([first,topup(),
        rail.claim({escrow:target,depositId:1n,recipient:("0x"+"33".repeat(32)) as Hex,to:target,deadline:123456n,signature:"0x1234",idempotencyKey:randomUUID()}),
        rail.refund({escrow:target,depositId:2n,idempotencyKey:randomUUID()})]);
      await vi.waitFor(()=>expect(rpc.getTransactionCount.mock.calls.length).toBeGreaterThanOrEqual(4));
      const start=performance.now();
      const client=await t.pool.connect();
      const wait=performance.now()-start;
      const locks=await client.query("select count(*)::int n from pg_locks where locktype='advisory' and database=(select oid from pg_database where datname=current_database())");
      client.release();
      const latency=performance.now()-start;
      expect(locks.rows[0].n).toBe(0);
      expect(latency).toBeLessThan(1000);
      release();
      await jobs;
      expect(state.nonces).toEqual([42,43,44]);
      expect(await rows()).toHaveLength(1);
      expect((await rows())[0].txHash).toMatch(/^pending:/);
      expect(t.pool.waitingCount).toBe(0);
      expect(t.pool.idleCount).toBe(t.pool.totalCount);
      expect(maxHoldMs).toBeLessThan(1000);
      console.info("Small pool timings",{poolWaitMs:wait,unrelatedQueryMs:latency,locksDuringRpc:locks.rows[0].n,lockUpperBoundMs:maxHoldMs});
    } finally {t.pool.off("acquire",take);t.pool.off("release",give);release();clock.mockRestore();vi.unstubAllEnvs();}
  });

  it("recovers a lost broadcast with the same signed bytes and reservation", async()=>{
    const {topup,rows}=await scenario();
    try {
      rpc.sendRawTransaction.mockRejectedValueOnce(Error("lost broadcast"));
      rpc.waitForTransactionReceipt.mockRejectedValueOnce(Error("no receipt"));
      expect(await topup()).toBe(false);
      const [pending]=await rows();
      await t.db.update(relayerDispatches).set({updatedAt:new Date(Date.now()-60000)})
        .where(eq(relayerDispatches.operationId,pending.id));
      expect(await topup()).toBe(true);
      expect(rpc.sendRawTransaction.mock.calls[1][0]).toEqual(rpc.sendRawTransaction.mock.calls[0][0]);
      expect((await rows()).map(r=>r.id)).toEqual([pending.id]);
    } finally {vi.unstubAllEnvs();}
  });

  it("rolls back failed reservations and repairs confirmation writes at the cap",async()=>{
    const {userId,target,rows,topup,state}=await scenario();
    try {
      await t.db.insert(smartAccountGasTopups).values([1,2].map(i=>({userId,smartAccountAddress:target,amountWei:"1",txHash:"tx"+i,createdAt:new Date(Date.now()-60000)})));
      const before=await t.db.select().from(relayerDispatches);
      await t.pool.query("alter table smart_account_gas_topups add constraint fail_insert check(tx_hash not like 'pending:%') not valid");
      expect(await topup()).toBe(false);
      expect(rpc.sendRawTransaction).not.toHaveBeenCalled();
      expect(await t.db.select().from(relayerDispatches)).toHaveLength(before.length);
      await t.pool.query("alter table smart_account_gas_topups drop constraint fail_insert, add constraint fail_write check(tx_hash like 'pending:%') not valid");
      expect(await topup()).toBe(false);
      expect(await rows()).toHaveLength(3);
      await t.pool.query("alter table smart_account_gas_topups drop constraint fail_write");
      expect(await topup()).toBe(true);
      state.credited=false;
      expect(await topup()).toBe(false);
      expect(rpc.sendRawTransaction).toHaveBeenCalledOnce();
      expect((await rows()).some(r=>r.txHash?.startsWith("pending:"))).toBe(false);
    } finally {vi.unstubAllEnvs();}
  });

  it("finalizes the Gateway row once across concurrent confirmed sweeps",async()=>{
    const {sweepPendingGatewayRows}=await import("./gateway-reconcile");
    const {userId}=await seed();
    const hash="0x"+"dd".repeat(32);
    await t.db.insert(gatewayMints).values({userId,sourceChain:"optimism",sourceDomain:2,destChain:"base",destDomain:6,
      networkMode:"mainnet",depositor:"sender",recipient:"recipient",amountUnits:100n,receiveUnits:90n,
      mintTxHash:hash,status:"attested",attestation:"0xab",attestationSig:"0xcd"});
    const relayEvm=vi.fn();
    const sweep=(state:"pending"|"confirmed")=>sweepPendingGatewayRows(t.db,"mainnet",{verifyBroadcast:async()=>state,relayEvm});
    expect((await sweep("pending")).finalizedMints).toBe(0);
    const results=await Promise.all([sweep("confirmed"),sweep("confirmed")]);
    expect(results[0].finalizedMints+results[1].finalizedMints).toBe(1);
    expect(relayEvm).not.toHaveBeenCalled();
    expect((await t.db.select().from(gatewayMints))[0]).toMatchObject({status:"finalized",mintTxHash:hash});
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
