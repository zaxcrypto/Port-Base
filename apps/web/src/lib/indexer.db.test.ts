import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { encodeAbiParameters, encodeEventTopics, type Address, type Hex } from "viem";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { escrowEvents, indexerCursors, notifications, payments, users, wallets } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import { USDC_ADDRESS, usdcAddressForMode } from "./chain";
import { escrowAbi, recipientKey } from "./escrow";
import { indexEscrow, reconcileEscrow, type EscrowChain, type IndexedLog } from "./indexer";

const ESCROW = "0x00000000000000000000000000000000000e5c20" as Address;
const DEST = "0x000000000000000000000000000000000000b0b0" as Address;
const GRACE_AGO = new Date(Date.now() - 60 * 60 * 1000);

describeDb("escrow indexer and reconciliation", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    t = await freshDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });
  beforeEach(async () => {
    await t.db.delete(escrowEvents);
    await t.db.delete(indexerCursors);
    await t.db.delete(payments);
  });

  let n = 20_000;
  async function sender() {
    const id = randomUUID();
    await t.db.insert(users).values({ id, name: "S", email: `${id}@example.com` });
    const address = `0x${(n++).toString(16).padStart(40, "0")}` as Address;
    await t.db.insert(wallets).values({ userId: id, circleWalletId: randomUUID(), circleIdempotencyKey: randomUUID(), address });
    return { id, address };
  }

  async function escrowPayment(over: Partial<typeof payments.$inferInsert> = {}) {
    const s = await sender();
    const xUserId = String(n++);
    const salt = `0x${randomUUID().replaceAll("-", "").padEnd(64, "0")}` as Hex;
    const [row] = await t.db
      .insert(payments)
      .values({
        senderUserId: s.id,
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
        escrowDepositId: BigInt(n++),
        refundDays: 7,
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        ...over,
      })
      .returning();
    return { row, sender: s };
  }

  let logIndex = 0;
  const meta = (block: bigint, address: Address = ESCROW) => ({ txHash: `0x${(++logIndex).toString(16).padStart(64, "0")}` as Hex, logIndex, blockNumber: block, address });
  /** The refund time every Deposited event here carries. */
  const REFUND_AT = 1_800_000_000n;
  const deposited = (block: bigint, p: { depositId: bigint; sender: Address; amount: bigint; fee: bigint; recipient: Hex }, address?: Address): IndexedLog => ({
    ...meta(block, address),
    topics: encodeEventTopics({ abi: escrowAbi, eventName: "Deposited", args: { depositId: p.depositId, sender: p.sender, token: USDC_ADDRESS } }) as Hex[],
    data: encodeAbiParameters(
      [{ type: "uint256" }, { type: "uint256" }, { type: "bytes32" }, { type: "uint256" }],
      [p.amount, p.fee, p.recipient, REFUND_AT],
    ),
  });
  const claimed = (block: bigint, depositId: bigint, to: Address): IndexedLog => ({
    ...meta(block),
    topics: encodeEventTopics({ abi: escrowAbi, eventName: "Claimed", args: { depositId, to } }) as Hex[],
    data: "0x",
  });
  const refunded = (block: bigint, depositId: bigint, to: Address): IndexedLog => ({
    ...meta(block),
    topics: encodeEventTopics({ abi: escrowAbi, eventName: "Refunded", args: { depositId, sender: to } }) as Hex[],
    data: "0x",
  });

  function chain(logs: IndexedLog[], latest: bigint, balance = 0n) {
    const ranges: [bigint, bigint][] = [];
    const c: EscrowChain = {
      latestBlock: async () => latest,
      logs: async (from, to) => (ranges.push([from, to]), logs.filter((l) => l.blockNumber >= from && l.blockNumber <= to)),
      escrowBalance: async () => balance,
    };
    return { c, ranges };
  }

  const opts = { escrow: ESCROW, startBlock: 100n, maxRange: 50n, networkMode: "mainnet" as const };
  const reload = async (id: string) => (await t.db.select().from(payments).where(eq(payments.id, id)))[0];

  it("indexes our events in bounded ranges, advances its cursor, and re-indexing changes nothing", async () => {
    const { row, sender: s } = await escrowPayment();
    const logs = [
      deposited(120n, { depositId: row.escrowDepositId!, sender: s.address, amount: 24_800_000n, fee: 200_000n, recipient: row.escrowRecipientKey as Hex }),
      claimed(180n, row.escrowDepositId!, DEST),
      deposited(130n, { depositId: 1n, sender: s.address, amount: 1n, fee: 0n, recipient: `0x${"00".repeat(31)}01` }, "0x0000000000000000000000000000000000000bad"),
    ];
    const { c, ranges } = chain(logs, 210n);
    await indexEscrow(t.db, c, opts);
    expect(ranges.every(([from, to]) => to - from + 1n <= 50n)).toBe(true);
    expect(ranges[0][0]).toBe(100n);
    const stored = await t.db.select().from(escrowEvents);
    expect(stored.map((e) => e.event).sort()).toEqual(["Claimed", "Deposited"]);
    const [cursor] = await t.db.select().from(indexerCursors);
    expect(cursor.block).toBe(210n);

    await t.db.delete(indexerCursors);
    await indexEscrow(t.db, chain(logs, 210n).c, opts);
    expect(await t.db.select().from(escrowEvents)).toHaveLength(2);
  });

  it("resumes from its cursor", async () => {
    const { c, ranges } = chain([], 300n);
    await t.db.insert(indexerCursors).values({ name: `escrow:mainnet:${ESCROW.toLowerCase()}`, block: 250n });
    await indexEscrow(t.db, c, opts);
    expect(ranges[0][0]).toBe(251n);
  });

  it("repairs a held payment to claimed or refunded from the chain's events", async () => {
    const a = await escrowPayment();
    const b = await escrowPayment();
    await indexEscrow(t.db, chain([claimed(110n, a.row.escrowDepositId!, DEST), refunded(111n, b.row.escrowDepositId!, b.sender.address)], 120n).c, opts);
    expect(await reload(a.row.id)).toMatchObject({ status: "claimed", claimedTo: DEST });
    expect((await reload(a.row.id)).claimTxHash).toMatch(/^0x/);
    expect(await reload(b.row.id)).toMatchObject({ status: "refunded" });
  });

  it("recovers a payment marked failed or pending whose deposit actually landed, matched by its unique recipient key", async () => {
    for (const status of ["failed", "pending"] as const) {
      const { row, sender: s } = await escrowPayment({ status, escrowDepositId: null });
      const log = deposited(105n, { depositId: 777n + BigInt(n++), sender: s.address, amount: 24_800_000n, fee: 200_000n, recipient: row.escrowRecipientKey as Hex });
      await t.db.delete(indexerCursors);
      await indexEscrow(t.db, chain([log], 106n).c, opts);
      const after = await reload(row.id);
      expect(after.status, status).toBe("held");
      expect(after.escrowDepositId).not.toBeNull();
    }
  });

  it("never moves a claimed or refunded payment back to held when an old Deposited event is re-indexed", async () => {
    for (const status of ["claimed", "refunded"] as const) {
      const { row, sender: s } = await escrowPayment({ status, claimedTo: status === "claimed" ? DEST : null });
      const log = deposited(105n, { depositId: row.escrowDepositId!, sender: s.address, amount: 24_800_000n, fee: 200_000n, recipient: row.escrowRecipientKey as Hex });
      await t.db.delete(indexerCursors);
      await indexEscrow(t.db, chain([log], 106n).c, opts);
      expect((await reload(row.id)).status, status).toBe(status);
    }
  });

  it("does not recover a payment when the deposit's amount or sender differs", async () => {
    const { row } = await escrowPayment({ status: "failed", escrowDepositId: null });
    const log = deposited(105n, { depositId: 999_999n, sender: "0x000000000000000000000000000000000000dEaD", amount: 24_800_000n, fee: 200_000n, recipient: row.escrowRecipientKey as Hex });
    await indexEscrow(t.db, chain([log], 106n).c, opts);
    expect((await reload(row.id)).status).toBe("failed");
  });

  it("reports a deposit no payment accounts for, once past the grace period", async () => {
    const { c } = chain([deposited(105n, { depositId: 4242n, sender: DEST, amount: 5n, fee: 0n, recipient: `0x${"42".repeat(32)}` })], 106n);
    await indexEscrow(t.db, c, opts);
    expect((await reconcileEscrow(t.db, chain([], 106n, 0n).c, opts)).orphanDeposits).toEqual([]);
    await t.db.update(escrowEvents).set({ indexedAt: GRACE_AGO });
    expect((await reconcileEscrow(t.db, chain([], 106n, 0n).c, opts)).orphanDeposits).toEqual([4242n]);
  });

  it("checks the escrow's on-chain balance against what the database says it holds", async () => {
    await escrowPayment(); // holds its 25 USDC total, fee included
    await escrowPayment({ status: "pending", escrowDepositId: null }); // may or may not have landed yet
    const held = 25_000_000n;
    const pending = 25_000_000n;

    expect((await reconcileEscrow(t.db, chain([], 1n, held).c, opts)).balance).toMatchObject({ ok: true });
    expect((await reconcileEscrow(t.db, chain([], 1n, held + pending).c, opts)).balance).toMatchObject({ ok: true });
    expect((await reconcileEscrow(t.db, chain([], 1n, held - 1n).c, opts)).balance).toMatchObject({ ok: false, onChain: held - 1n });
    expect((await reconcileEscrow(t.db, chain([], 1n, held + pending + 1n).c, opts)).balance).toMatchObject({ ok: false });
  });

  it("keeps a previous escrow's deposits apart, as deposit IDs restart in every escrow", async () => {
    const NEW = "0x00000000000000000000000000000000000e5c21" as Address;
    const next = { escrow: NEW, previousEscrow: ESCROW, startBlock: 100n, maxRange: 50n, networkMode: "mainnet" as const };
    // Deposit 7 in the old escrow, still held there, and deposit 7 in the new one.
    const old = await escrowPayment({ escrowDepositId: 7n });
    const fresh = await escrowPayment({ escrowAddress: NEW, escrowDepositId: 7n });

    await indexEscrow(t.db, chain([claimed(110n, 7n, DEST)].map((log) => ({ ...log, address: NEW })), 120n).c, next);
    expect(await reload(fresh.row.id)).toMatchObject({ status: "claimed" });
    expect(await reload(old.row.id)).toMatchObject({ status: "held" });

    // Reconciling the new escrow leaves the old escrow's 25 USDC out.
    await t.db.update(payments).set({ status: "held" }).where(eq(payments.id, fresh.row.id));
    expect((await reconcileEscrow(t.db, chain([], 120n, 25_000_000n).c, next)).balance).toMatchObject({ ok: true, held: 25_000_000n });
  });

  it("keeps one indexer cursor per escrow contract", async () => {
    const NEW = "0x00000000000000000000000000000000000e5c22" as Address;
    await indexEscrow(t.db, chain([], 110n).c, { escrow: ESCROW, startBlock: 100n, maxRange: 50n, networkMode: "mainnet" });
    await indexEscrow(t.db, chain([], 210n).c, { escrow: NEW, previousEscrow: ESCROW, startBlock: 200n, maxRange: 50n, networkMode: "mainnet" });
    const cursors = await t.db.select({ name: indexerCursors.name }).from(indexerCursors);
    expect(new Set(cursors.map((c) => c.name))).toEqual(
      new Set([`escrow:mainnet:${ESCROW.toLowerCase()}`, `escrow:mainnet:${NEW.toLowerCase()}`]),
    );
  });

  it("reconciles each asset's balance and the multi-asset contract's heldTotal independently", async () => {
    const usdc = usdcAddressForMode("mainnet").toLowerCase() as Address;
    const NFLX = "0xb20000000000000000000058b8c947e44011dfe6" as Address;
    await escrowPayment({ tokenAddress: usdc, tokenSymbol: "USDC", tokenDecimals: 6, amountUnits: 25_000_000n });
    await escrowPayment({ tokenAddress: NFLX, tokenSymbol: "NFLX", tokenDecimals: 8, amountUnits: 300_000_000n });

    const balances = new Map<Address, bigint>([[usdc, 25_000_000n], [NFLX, 300_000_000n]]);
    const heldTotals = new Map<Address, bigint>([[usdc, 25_000_000n], [NFLX, 300_000_000n]]);
    const c: EscrowChain = {
      latestBlock: async () => 1n,
      logs: async () => [],
      escrowBalance: async () => balances.get(usdc)!,
      escrowAssetBalance: async (token) => balances.get(token.toLowerCase() as Address) ?? 0n,
      heldTotal: async (token) => heldTotals.get(token.toLowerCase() as Address) ?? null,
    };

    const r = await reconcileEscrow(t.db, c, opts);
    expect(r.balance).toMatchObject({ ok: true, held: 25_000_000n });
    expect(r.assets.find((a) => a.token === NFLX)).toMatchObject({ ok: true, held: 300_000_000n, heldTotal: 300_000_000n });

    // A stock-balance drift fails that asset only; the USDC check stays green.
    balances.set(NFLX, 299_999_999n);
    const drifted = await reconcileEscrow(t.db, c, opts);
    expect(drifted.assets.find((a) => a.token === NFLX)?.ok).toBe(false);
    expect(drifted.balance.ok).toBe(true);

    // And the contract's own accounting must agree with the held rows exactly.
    balances.set(NFLX, 300_000_000n);
    heldTotals.set(NFLX, 300_000_001n);
    const mismatch = await reconcileEscrow(t.db, c, opts);
    expect(mismatch.assets.find((a) => a.token === NFLX)?.ok).toBe(false);
  });

  it("one unreadable token never blinds the sweep: USDC still reconciles and alerts", async () => {
    const usdc = usdcAddressForMode("mainnet").toLowerCase() as Address;
    // A payment row carrying a token contract that does not exist on this chain (for example a
    // foreign-chain address written by a bug or a migration) reverts its balanceOf read.
    // Deliberately not the mode's USDC address: a contract that was never deployed on this chain.
    const PHANTOM = "0x000000000000000000000000000000000000dead" as Address;
    await escrowPayment({ tokenAddress: usdc, tokenSymbol: "USDC", tokenDecimals: 6, amountUnits: 25_000_000n });
    await escrowPayment({ tokenAddress: PHANTOM, tokenSymbol: "WSTK", tokenDecimals: 8, amountUnits: 100_000_000n });

    const c: EscrowChain = {
      latestBlock: async () => 1n,
      logs: async () => [],
      escrowBalance: async () => 25_000_000n,
      escrowAssetBalance: async (token) => {
        if (token.toLowerCase() === PHANTOM) {
          throw new Error('The contract function "balanceOf" returned no data ("0x").');
        }
        return 25_000_000n;
      },
      heldTotal: async () => null,
    };

    // Before the fix this threw and the entire reconciliation phase reported dead, USDC included.
    const r = await reconcileEscrow(t.db, c, opts);
    const phantom = r.assets.find((a) => a.token === PHANTOM);
    expect(phantom?.ok).toBe(false);
    expect(phantom?.error).toContain("balanceOf");
    expect(phantom?.held).toBe(100_000_000n);
    // The USDC bucket is unaffected: its own check still ran and still passes.
    expect(r.balance).toMatchObject({ ok: true, held: 25_000_000n });
  });
  it("settles a Claimed or Refunded event only on the payment's own network", async () => {
    for (const mode of ["testnet", "mainnet"] as const) {
      const other = mode === "testnet" ? "mainnet" : "testnet";
      const depositId = 880_000n + BigInt(n++);
      const onMode = await escrowPayment({ networkMode: mode, escrowDepositId: depositId });
      const onOther = await escrowPayment({ networkMode: other, escrowDepositId: depositId });

      await t.db.delete(indexerCursors);
      await indexEscrow(t.db, chain([claimed(110n, depositId, DEST)], 120n).c, { ...opts, networkMode: mode });
      expect(await reload(onMode.row.id), mode).toMatchObject({ status: "claimed", claimedTo: DEST });
      expect(await reload(onOther.row.id), mode).toMatchObject({ status: "held" });

      const afterRefund = await escrowPayment({ networkMode: mode, escrowDepositId: depositId + 1n });
      const stillHeld = await escrowPayment({ networkMode: other, escrowDepositId: depositId + 1n });
      await indexEscrow(t.db, chain([refunded(115n, depositId + 1n, stillHeld.sender.address)], 120n).c, { ...opts, networkMode: other });
      expect(await reload(stillHeld.row.id)).toMatchObject({ status: "refunded" });
      expect(await reload(afterRefund.row.id)).toMatchObject({ status: "held" });
    }
  });

  it("keeps legacy null-address payments on separate networks apart, notification included", async () => {
    const depositId = 881_000n + BigInt(n++);
    // Legacy rows predate escrow_address: NULL counts as the current escrow on each network.
    const testnetRow = await escrowPayment({ networkMode: "testnet", escrowAddress: null, escrowDepositId: depositId });
    const mainnetRow = await escrowPayment({ networkMode: "mainnet", escrowAddress: null, escrowDepositId: depositId });

    await indexEscrow(t.db, chain([claimed(110n, depositId, DEST)], 120n).c, { ...opts, networkMode: "testnet" });
    expect(await reload(testnetRow.row.id)).toMatchObject({ status: "claimed" });
    expect(await reload(mainnetRow.row.id)).toMatchObject({ status: "held" });

    const notified = await t.db.select({ dedupeKey: notifications.dedupeKey }).from(notifications);
    const keys = notified.map((r) => r.dedupeKey);
    expect(keys).toContain(`payment:claimed:${testnetRow.row.id}`);
    expect(keys).not.toContain(`payment:claimed:${mainnetRow.row.id}`);
  });

  it("reports an orphan only on the network the deposit event came from", async () => {
    const depositId = 882_000n + BigInt(n++);
    // A payment exists only on testnet; a Deposited event arrives on mainnet for the same escrow and id.
    await escrowPayment({ networkMode: "testnet", escrowDepositId: depositId });
    await t.db.insert(escrowEvents).values({
      networkMode: "mainnet",
      txHash: `0x${(++logIndex).toString(16).padStart(64, "0")}`,
      logIndex,
      blockNumber: 105n,
      event: "Deposited",
      escrowAddress: ESCROW.toLowerCase(),
      depositId,
      args: {},
      indexedAt: GRACE_AGO,
    });
    const mainnet = await reconcileEscrow(t.db, chain([], 106n, 0n).c, { ...opts, networkMode: "mainnet" });
    expect(mainnet.orphanDeposits).toEqual([depositId]);
    // On testnet the same-network payment accounts for the deposit id, so nothing is an orphan there.
    await t.db.insert(escrowEvents).values({
      networkMode: "testnet",
      txHash: `0x${(++logIndex).toString(16).padStart(64, "0")}`,
      logIndex,
      blockNumber: 105n,
      event: "Deposited",
      escrowAddress: ESCROW.toLowerCase(),
      depositId,
      args: {},
      indexedAt: GRACE_AGO,
    });
    const testnet = await reconcileEscrow(t.db, chain([], 106n, 0n).c, { ...opts, networkMode: "testnet" });
    expect(testnet.orphanDeposits).toEqual([]);
  });

  it("reconciles the network it is given, not the configured default", async () => {
    const saved = process.env.NEXT_PUBLIC_DEFAULT_NETWORK_MODE;
    try {
      const seenTokens: string[] = [];
      const counting = (balance: bigint): EscrowChain => ({
        latestBlock: async () => 1n,
        logs: async () => [],
        escrowBalance: async () => balance,
        escrowAssetBalance: async (token) => (seenTokens.push(token.toLowerCase()), balance),
        heldTotal: async () => null,
      });
      const trackingLike = { escrow: ESCROW, previousEscrow: undefined as Address | undefined };

      // Default env unset (mainnet) but the pass targets testnet: testnet rows and testnet USDC.
      delete process.env.NEXT_PUBLIC_DEFAULT_NETWORK_MODE;
      const tP = await escrowPayment({ networkMode: "testnet", escrowDepositId: 883_000n + BigInt(n++) });
      const r1 = await reconcileEscrow(t.db, counting(25_000_000n), { ...trackingLike, networkMode: "testnet" });
      expect(seenTokens).toContain(usdcAddressForMode("testnet").toLowerCase());
      expect(r1.balance).toMatchObject({ ok: true, held: 25_000_000n });
      expect(tP.row.networkMode).toBe("testnet");

      // And the mirror: env defaults to testnet but the pass targets mainnet.
      process.env.NEXT_PUBLIC_DEFAULT_NETWORK_MODE = "testnet";
      seenTokens.length = 0;
      const mP = await escrowPayment({ networkMode: "mainnet", escrowDepositId: 884_000n + BigInt(n++) });
      const r2 = await reconcileEscrow(t.db, counting(25_000_000n), { ...trackingLike, networkMode: "mainnet" });
      expect(seenTokens).toContain(usdcAddressForMode("mainnet").toLowerCase());
      expect(r2.balance).toMatchObject({ ok: true, held: 25_000_000n });
      expect(mP.row.networkMode).toBe("mainnet");
    } finally {
      if (saved === undefined) delete process.env.NEXT_PUBLIC_DEFAULT_NETWORK_MODE;
      else process.env.NEXT_PUBLIC_DEFAULT_NETWORK_MODE = saved;
    }
  });
});
