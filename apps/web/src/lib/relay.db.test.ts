import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { encodeEventTopics, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, expect, it } from "vitest";
import { payments, users, wallets } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import { USDC_ADDRESS } from "./chain";
import { requestClaim } from "./claims";
import { escrowAbi, recipientKey } from "./escrow";
import { runRelayWorker, submitClaim, submitClaims, submitRefunds, syncRelays, type RelayRail } from "./relay";
import type { ChainLog, TrackingDeps } from "./tracking";

const ESCROW = "0x00000000000000000000000000000000000e5c20" as Address;
const ESCROWS = { escrow: ESCROW };
const SIGNER = privateKeyToAccount(`0x${"ab".repeat(32)}`);
const DEST = "0x000000000000000000000000000000000000b0b0" as Address;
const HASH = `0x${"88".repeat(32)}` as Hex;
const DAY = 24 * 60 * 60 * 1000;

describeDb("relayer and refund keeper", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    t = await freshDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });

  let n = 9000;
  let depositId = 500n;
  async function held(over: Partial<typeof payments.$inferInsert> = {}, now = new Date(), withOtherWallet = false) {
    const sender = randomUUID();
    await t.db.insert(users).values({ id: sender, name: "S", email: `${sender}@example.com` });
    const walletMode = over.networkMode === "testnet" ? "testnet" : "mainnet";
    let otherAddress: Address | undefined;
    if (withOtherWallet) {
      const otherMode = walletMode === "mainnet" ? "testnet" : "mainnet";
      otherAddress = `0x${(n++).toString(16).padStart(40, "0")}` as Address;
      await t.db.insert(wallets).values({ userId: sender, networkMode: otherMode, circleWalletId: randomUUID(), circleIdempotencyKey: randomUUID(), address: otherAddress, blockchain: otherMode === "testnet" ? "ARC-TESTNET" : "ARC" });
    }
    const senderAddress = `0x${(n++).toString(16).padStart(40, "0")}` as Address;
    await t.db.insert(wallets).values({ userId: sender, networkMode: walletMode, circleWalletId: randomUUID(), circleIdempotencyKey: randomUUID(), address: senderAddress, blockchain: walletMode === "testnet" ? "ARC-TESTNET" : "ARC" });
    const xUserId = String(n++);
    const salt = `0x${randomUUID().replaceAll("-", "").padEnd(64, "0")}` as Hex;
    const [row] = await t.db
      .insert(payments)
      .values({
        senderUserId: sender,
        idempotencyKey: randomUUID(),
        requestFingerprint: `h|${n}`,
        recipientAccountId: xUserId,
        recipientHandle: "newuser",
        route: "escrow",
        status: "held",
        tokenAddress: USDC_ADDRESS.toLowerCase(),
        amountUnits: 25_000_000n,
        feeUnits: 200_000n,
        escrowSalt: salt,
        escrowRecipientKey: recipientKey("x", xUserId, salt),
        escrowDepositId: depositId++,
        refundDays: 30,
        expiresAt: new Date(now.getTime() + 20 * DAY),
        circleTxId: `circle-${n}`,
        ...over,
      })
      .returning();
    return { row, xUserId, senderAddress, otherAddress };
  }

  async function claimed(now = new Date()) {
    const p = await held({}, now);
    const res = await requestClaim(t.db, { signer: SIGNER, escrow: ESCROW, now: () => now }, { platform: "x", accountId: p.xUserId, paymentId: p.row.id, to: DEST });
    if (!res.ok) throw new Error(res.reason);
    return { ...p, claim: res.claim };
  }

  function rail(fail = false, delayMs = 0) {
    const calls: { kind: "claim" | "refund"; args: Record<string, unknown> }[] = [];
    const r: RelayRail = {
      async claim(args) {
        calls.push({ kind: "claim", args });
        if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
        if (fail) throw new Error("Circle down");
        return `relay-claim-${randomUUID()}`;
      },
      async refund(args) {
        calls.push({ kind: "refund", args });
        if (fail) throw new Error("Circle down");
        return `relay-refund-${randomUUID()}`;
      },
    };
    return { r, calls };
  }

  const claimedLog = (id: bigint, to: Address, address: Address = ESCROW): ChainLog => ({
    address,
    topics: encodeEventTopics({ abi: escrowAbi, eventName: "Claimed", args: { depositId: id, to } }) as Hex[],
    data: "0x",
  });
  const refundedLog = (id: bigint, sender: Address): ChainLog => ({
    address: ESCROW,
    topics: encodeEventTopics({ abi: escrowAbi, eventName: "Refunded", args: { depositId: id, sender } }) as Hex[],
    data: "0x",
  });

  const tracking = (state: string, logs: ChainLog[] = [], status: "success" | "reverted" = "success"): TrackingDeps => ({
    escrow: ESCROW,
    circleTx: async () => ({ state, txHash: HASH }),
    receipt: async () => ({ status, logs, blockNumber: 1n }),
    blockTime: async () => new Date(),
  });

  const reload = async (id: string) => (await t.db.select().from(payments).where(eq(payments.id, id)))[0];

  // --- claims ----------------------------------------------------------------------------------------

  it("submits a signed claim through the relayer with exactly the signed values", async () => {
    const { row, claim } = await claimed();
    const { r, calls } = rail();
    await submitClaims(t.db, r, ESCROWS);
    const mine = calls.filter((c) => c.args.depositId === row.escrowDepositId);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      kind: "claim",
      args: { depositId: row.escrowDepositId, recipient: row.escrowRecipientKey, to: DEST, deadline: claim.deadline, signature: claim.signature },
    });
    expect((await reload(row.id)).claimCircleTxId).toMatch(/^relay-claim-/);
  });

  it("lets only one worker submit a claim, even when they all picked it up at once", async () => {
    const { row } = await claimed();
    // Skip the candidate query, as workers on different servers may both have read it before either leased.
    const { r, calls } = rail(false, 150);
    const results = await Promise.all([submitClaim(t.db, r, row.id, ESCROWS), submitClaim(t.db, r, row.id, ESCROWS), submitClaim(t.db, r, row.id, ESCROWS)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  it("submits each claim once, even when workers race", async () => {
    const { row } = await claimed();
    // A slow relayer, so the racing workers really overlap while the first one is submitting.
    const { r, calls } = rail(false, 150);
    await Promise.all([submitClaims(t.db, r, ESCROWS), submitClaims(t.db, r, ESCROWS), submitClaims(t.db, r, ESCROWS)]);
    await submitClaims(t.db, r, ESCROWS);
    expect(calls.filter((c) => c.args.depositId === row.escrowDepositId)).toHaveLength(1);
  });

  it("drops a claim whose signature expired before it was submitted, so the owner can ask again", async () => {
    const past = new Date(Date.now() - 20 * 60 * 1000);
    const { row } = await claimed(past);
    const { r, calls } = rail();
    await submitClaims(t.db, r, ESCROWS);
    expect(calls.filter((c) => c.args.depositId === row.escrowDepositId)).toHaveLength(0);
    expect(await reload(row.id)).toMatchObject({ status: "held", claimSignature: null, claimDeadline: null, claimedTo: null });
  });

  it("marks the payment claimed once Circle confirms and the escrow emitted Claimed for this deposit and destination", async () => {
    const { row } = await claimed();
    await submitClaims(t.db, rail().r, ESCROWS);
    await syncRelays(t.db, tracking("COMPLETE", [claimedLog(row.escrowDepositId!, DEST)]), "mainnet");
    expect(await reload(row.id)).toMatchObject({ status: "claimed", claimTxHash: HASH, claimedTo: DEST });
  });

  it("never marks a claim done on an event for another destination, deposit or contract", async () => {
    const { row } = await claimed();
    await submitClaims(t.db, rail().r, ESCROWS);
    for (const log of [
      claimedLog(row.escrowDepositId!, "0x000000000000000000000000000000000000dEaD"),
      claimedLog(row.escrowDepositId! + 1000n, DEST),
      claimedLog(row.escrowDepositId!, DEST, "0x0000000000000000000000000000000000000bad"),
    ]) {
      await syncRelays(t.db, tracking("COMPLETE", [log]), "mainnet");
      expect((await reload(row.id)).status).toBe("held");
    }
  });

  it("clears a claim Circle failed, so the owner can claim again", async () => {
    const { row } = await claimed();
    await submitClaims(t.db, rail().r, ESCROWS);
    await syncRelays(t.db, tracking("FAILED"), "mainnet");
    expect(await reload(row.id)).toMatchObject({ status: "held", claimSignature: null, claimCircleTxId: null, claimedTo: null });
  });

  // --- refunds ---------------------------------------------------------------------------------------

  it("refunds a deposit once its expiry has passed, and not before", async () => {
    const due = await held({ expiresAt: new Date(Date.now() - 2 * 60 * 1000) });
    const justExpired = await held({ expiresAt: new Date(Date.now() - 1000) });
    const notYet = await held({ expiresAt: new Date(Date.now() + DAY) });
    const { r, calls } = rail();
    await submitRefunds(t.db, r, ESCROWS);
    expect(calls.filter((c) => c.args.depositId === due.row.escrowDepositId)).toEqual([{ kind: "refund", args: expect.objectContaining({ depositId: due.row.escrowDepositId }) }]);
    expect(calls.filter((c) => c.args.depositId === notYet.row.escrowDepositId)).toHaveLength(0);
    // A minute's margin past expiry, so the refund never reaches the chain before it is allowed.
    expect(calls.filter((c) => c.args.depositId === justExpired.row.escrowDepositId)).toHaveLength(0);
    expect((await reload(due.row.id)).refundCircleTxId).toMatch(/^relay-refund-/);
  });

  it("does not refund while a claim is being submitted", async () => {
    const { row } = await claimed();
    await submitClaims(t.db, rail().r, ESCROWS);
    await t.db.update(payments).set({ expiresAt: new Date(Date.now() - 2 * 60 * 1000) }).where(eq(payments.id, row.id));
    const { r, calls } = rail();
    await submitRefunds(t.db, r, ESCROWS);
    expect(calls.filter((c) => c.args.depositId === row.escrowDepositId)).toHaveLength(0);
  });

  it("marks the payment refunded once the escrow emitted Refunded to the sender", async () => {
    const { row, senderAddress } = await held({ expiresAt: new Date(Date.now() - 2 * 60 * 1000) });
    await submitRefunds(t.db, rail().r, ESCROWS);
    await syncRelays(t.db, tracking("COMPLETE", [refundedLog(row.escrowDepositId!, senderAddress)]), "mainnet");
    expect(await reload(row.id)).toMatchObject({ status: "refunded", refundTxHash: HASH });
  });

  it("never marks a refund done on an event for another sender or deposit", async () => {
    const { row, senderAddress } = await held({ expiresAt: new Date(Date.now() - 2 * 60 * 1000) });
    await submitRefunds(t.db, rail().r, ESCROWS);
    for (const log of [refundedLog(row.escrowDepositId!, "0x000000000000000000000000000000000000dEaD"), refundedLog(row.escrowDepositId! + 1000n, senderAddress)]) {
      await syncRelays(t.db, tracking("COMPLETE", [log]), "mainnet");
      expect((await reload(row.id)).status).toBe("held");
    }
  });

  it("retries a refund Circle failed, as a new transaction (a reused idempotency key would return the failed one)", async () => {
    const { row } = await held({ expiresAt: new Date(Date.now() - 2 * 60 * 1000) });
    const first = rail();
    await submitRefunds(t.db, first.r, ESCROWS);
    await syncRelays(t.db, tracking("FAILED"), "mainnet");
    expect(await reload(row.id)).toMatchObject({ status: "held", refundCircleTxId: null, refundAttempts: 1 });
    const again = rail();
    await submitRefunds(t.db, again.r, ESCROWS);
    const firstCall = first.calls.find((c) => c.args.depositId === row.escrowDepositId)!;
    const retryCall = again.calls.find((c) => c.args.depositId === row.escrowDepositId)!;
    expect(retryCall.args.idempotencyKey).not.toBe(firstCall.args.idempotencyKey);
  });

  it("refunds only the given payment when a paymentId scope is passed", async () => {
    const mine = await held({ expiresAt: new Date(Date.now() - 2 * 60 * 1000) });
    const other = await held({ expiresAt: new Date(Date.now() - 2 * 60 * 1000) });
    const { r, calls } = rail();
    const submitted = await submitRefunds(t.db, r, ESCROWS, new Date(), { paymentId: mine.row.id });
    expect(submitted).toBe(1);
    expect(calls.filter((c) => c.args.depositId === mine.row.escrowDepositId)).toHaveLength(1);
    expect(calls.filter((c) => c.args.depositId === other.row.escrowDepositId)).toHaveLength(0);
    expect((await reload(other.row.id)).refundCircleTxId).toBeNull();
  });

  it("keeps the claim when the relayer cannot reach Circle, and tries again next pass", async () => {
    const { row } = await claimed();
    await submitClaims(t.db, rail(true).r, ESCROWS);
    expect(await reload(row.id)).toMatchObject({ claimCircleTxId: null, claimedTo: DEST });
    const ok = rail();
    await submitClaims(t.db, ok.r, ESCROWS);
    expect(ok.calls.filter((c) => c.args.depositId === row.escrowDepositId)).toHaveLength(1);
  });

  it("runs a full relay pass", async () => {
    const { row } = await claimed();
    const report = await runRelayWorker(t.db, { rail: rail().r, tracking: tracking("SENT"), networkMode: "mainnet" });
    expect(report.claimsSubmitted).toBeGreaterThanOrEqual(1);
    expect((await reload(row.id)).claimCircleTxId).toBeTruthy();
  });

  it("relays each claim and refund to the escrow its deposit is in", async () => {
    const NEW = "0x00000000000000000000000000000000000e5c21" as Address;
    const escrows = { escrow: NEW, previousEscrow: ESCROW };
    const old = await claimed(); // recorded before payments kept their escrow
    const due = await held({ escrowAddress: NEW, expiresAt: new Date(Date.now() - 2 * 60 * 1000) });
    const { r, calls } = rail();
    await submitClaims(t.db, r, escrows);
    await submitRefunds(t.db, r, escrows);
    expect(calls.find((c) => c.kind === "claim" && c.args.depositId === old.row.escrowDepositId)?.args.escrow).toBe(ESCROW.toLowerCase());
    expect(calls.find((c) => c.kind === "refund" && c.args.depositId === due.row.escrowDepositId)?.args.escrow).toBe(NEW);
  });
  it("syncs relays only on the given network, and only for one payment when scoped", async () => {
    const queried: string[] = [];
    const counting = (state: string, logs: ChainLog[] = []): TrackingDeps => ({
      escrow: ESCROW,
      circleTx: async (txId: string) => (queried.push(txId), { state, txHash: HASH }),
      receipt: async () => ({ status: "success" as const, logs, blockNumber: 1n }),
      blockTime: async () => new Date(),
    });

    const main = await held({ claimCircleTxId: "claim-main" });
    const test = await held({ networkMode: "testnet", claimCircleTxId: "claim-test" });
    await syncRelays(t.db, counting("FAILED"), "mainnet");
    expect(queried).toContain("claim-main");
    expect(queried).not.toContain("claim-test");
    expect(await reload(test.row.id)).toMatchObject({ status: "held", claimCircleTxId: "claim-test" });
    expect(await reload(main.row.id)).toMatchObject({ status: "held", claimCircleTxId: null });

    queried.length = 0;
    await syncRelays(t.db, counting("FAILED"), "testnet");
    expect(queried).toEqual(["claim-test"]);
    expect(await reload(test.row.id)).toMatchObject({ status: "held", claimCircleTxId: null });

    queried.length = 0;
    const a = await held({ refundCircleTxId: "refund-a" });
    const b = await held({ refundCircleTxId: "refund-b" });
    await syncRelays(t.db, counting("FAILED"), "mainnet", { paymentId: a.row.id });
    expect(queried).toEqual(["refund-a"]);
    expect(await reload(a.row.id)).toMatchObject({ refundCircleTxId: null });
    expect(await reload(b.row.id)).toMatchObject({ refundCircleTxId: "refund-b" });
  });

  it("matches a refund's sender to the wallet on the payment's own network", async () => {
    for (const mode of ["mainnet", "testnet"] as const) {
      const { row, senderAddress, otherAddress } = await held({ networkMode: mode, expiresAt: new Date(Date.now() - 2 * 60 * 1000) }, new Date(), true);
      await submitRefunds(t.db, rail().r, ESCROWS);

      // A Refunded event paying the other network's wallet is not this payment's refund.
      await syncRelays(t.db, tracking("COMPLETE", [refundedLog(row.escrowDepositId!, otherAddress!)]), mode);
      expect(await reload(row.id)).toMatchObject({ status: "held" });

      await syncRelays(t.db, tracking("COMPLETE", [refundedLog(row.escrowDepositId!, senderAddress)]), mode);
      expect(await reload(row.id)).toMatchObject({ status: "refunded", refundTxHash: HASH });
    }
  });
});
