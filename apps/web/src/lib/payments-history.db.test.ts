import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { cryptoTransfers, fazerTransfers, payments, profiles, users, wallets } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import { pagedHistory, toPaymentResponse, toTransferResponse, toWalletResponse } from "./payments";

const SITE = "http://localhost:3000";
const SECRET = "claim-link-secret-for-tests-0123456789";
const BASE = new Date("2026-10-10T06:00:00.000Z").getTime();

describeDb("payments history pagination", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    t = await freshDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });

  let n = 0;
  /** A Fazer user with a wallet, a profile and a Fazer ID. */
  async function account(username: string) {
    const id = randomUUID();
    const address = `0x${(++n).toString(16).padStart(40, "0")}`;
    await t.db.insert(users).values({ id, name: username, email: `${id}@example.com` });
    await t.db.insert(wallets).values({ userId: id, circleWalletId: randomUUID(), circleIdempotencyKey: randomUUID(), address });
    await t.db.insert(profiles).values({ userId: id, username, displayName: username });
    return { id, address, username };
  }

  const at = (i: number) => new Date(BASE + i * 60_000);

  /** A social/direct payment row by explicit insert (createdAt controlled for ordering). */
  const insertPayment = async (p: {
    senderUserId: string;
    recipientUserId?: string;
    route: "direct" | "escrow";
    status: "pending" | "completed" | "held" | "claimed" | "failed";
    at: number;
    claimedTo?: string;
  }) =>
    (
      await t.db
        .insert(payments)
        .values({
          id: randomUUID(),
          senderUserId: p.senderUserId,
          idempotencyKey: randomUUID(),
          requestFingerprint: "fp",
          recipientPlatform: "x",
          recipientAccountId: `${9_000_000_000 + ++n}`,
          recipientHandle: "someone",
          recipientUserId: p.recipientUserId ?? null,
          route: p.route,
          status: p.status as "completed",
          tokenAddress: "0x3600000000000000000000000000000000000000",
          amountUnits: 1_000_000n,
          feeUnits: 0n,
          claimedTo: p.claimedTo ?? null,
          ...(p.route === "escrow"
            ? {
                escrowSalt: `0x${"ab".repeat(32)}`,
                escrowRecipientKey: `0x${"cd".repeat(32)}`,
                escrowAddress: "0x00000000000000000000000000000000000e5c20",
                refundDays: 7,
                escrowDepositId: BigInt(++n),
                expiresAt: at(p.at + 7 * 24 * 60),
                claimTokenHash: `${++n}`.padStart(64, "0"),
              }
            : {}),
          createdAt: new Date(at(p.at)),
        })
        .returning()
    )[0];

  const insertTransfer = async (p: {
    senderUserId: string;
    recipientUserId: string;
    recipientUsername: string;
    at: number;
    status?: "pending" | "completed" | "failed";
  }) =>
    (
      await t.db
        .insert(fazerTransfers)
        .values({
          id: randomUUID(),
          senderUserId: p.senderUserId,
          recipientUserId: p.recipientUserId,
          recipientUsername: p.recipientUsername,
          idempotencyKey: randomUUID(),
          chain: "base",
          senderAddress: `0x${(++n).toString(16).padStart(40, "0")}`,
          recipientAddress: `0x${(++n).toString(16).padStart(40, "0")}`,
          amountUnits: 2_000_000n,
          status: p.status ?? "completed",
          createdAt: new Date(at(p.at)),
        })
        .returning()
    )[0];

  /** A send to a plain wallet address (crypto_transfers). */
  const insertWallet = async (p: { userId: string; toAddress?: string; status?: "pending" | "completed" | "failed"; at: number }) =>
    (
      await t.db
        .insert(cryptoTransfers)
        .values({
          id: randomUUID(),
          userId: p.userId,
          idempotencyKey: randomUUID(),
          chain: "base",
          fromAddress: `0x${(++n).toString(16).padStart(40, "0")}`,
          toAddress: p.toAddress ?? `0x${(++n).toString(16).padStart(40, "0")}`,
          amountUnits: 3_000_000n,
          txHash: `0x${(++n).toString(16).padStart(64, "0")}`,
          status: p.status ?? "completed",
          createdAt: new Date(at(p.at)),
        })
        .returning()
    )[0];

  it("pages a mixed history of payments and Fazer-ID transfers, newest first", async () => {
    const me = await account("alice");
    const bob = await account("bob");
    const stranger = await account("carol");

    // 23 rows for `me`, interleaved across both tables; a few foreign rows that must not show.
    const expected: Array<{ kind: "p" | "t" | "w"; id: string }> = [];
    for (let i = 0; i < 18; i++) {
      const kind = i % 3 === 0 ? "t" : "p";
      const row =
        kind === "t"
          ? await insertTransfer(
              i % 2 === 0
                ? { senderUserId: me.id, recipientUserId: bob.id, recipientUsername: "bob", at: i }
                : { senderUserId: bob.id, recipientUserId: me.id, recipientUsername: "alice", at: i },
            )
          : await insertPayment({
              senderUserId: i % 2 === 0 ? me.id : bob.id,
              recipientUserId: i % 2 === 0 ? bob.id : me.id,
              route: "direct",
              status: "completed",
              at: i,
            });
      expected.push({ kind, id: row.id });
    }
    const social = await insertPayment({ senderUserId: me.id, route: "escrow", status: "held", at: 18 });
    expected.push({ kind: "p", id: social.id });
    const claimedIn = await insertPayment({ senderUserId: bob.id, route: "escrow", status: "claimed", at: 19, claimedTo: me.address });
    expected.push({ kind: "p", id: claimedIn.id });
    const tIn = await insertTransfer({ senderUserId: bob.id, recipientUserId: me.id, recipientUsername: "alice", at: 20 });
    expected.push({ kind: "t", id: tIn.id });
    const tOut = await insertTransfer({ senderUserId: me.id, recipientUserId: bob.id, recipientUsername: "bob", at: 21 });
    expected.push({ kind: "t", id: tOut.id });
    const directIn = await insertPayment({ senderUserId: bob.id, recipientUserId: me.id, route: "direct", status: "completed", at: 22 });
    expected.push({ kind: "p", id: directIn.id });
    const walletOut = await insertWallet({ userId: me.id, at: 23 });
    expected.push({ kind: "w", id: walletOut.id });
    const walletPending = await insertWallet({ userId: me.id, status: "pending", at: 24 });
    expected.push({ kind: "w", id: walletPending.id });
    const walletFailed = await insertWallet({ userId: me.id, status: "failed", at: 25 });
    expected.push({ kind: "w", id: walletFailed.id });

    // A stranger's rows, payments, transfers and wallet sends alike, never surface elsewhere.
    await insertPayment({ senderUserId: stranger.id, recipientUserId: bob.id, route: "direct", status: "completed", at: 50 });
    await insertTransfer({ senderUserId: stranger.id, recipientUserId: bob.id, recipientUsername: "bob", at: 51 });
    await insertWallet({ userId: stranger.id, at: 52 });

    const page1 = await pagedHistory(t.db, me.id, 1, 10);
    const page2 = await pagedHistory(t.db, me.id, 2, 10);
    const page3 = await pagedHistory(t.db, me.id, 3, 10);
    expect(page1.total).toBe(26);
    expect(page1.items).toHaveLength(10);
    expect(page2.items).toHaveLength(10);
    expect(page3.items).toHaveLength(6);

    // Strict created_at desc across ALL THREE tables, in insertion order (i ascending == created_at ascending).
    const wanted = expected.slice().reverse();
    const got = [...page1.items, ...page2.items, ...page3.items].map((i) => ({
      kind: i.kind === "payment" ? "p" : i.kind === "wallet" ? "w" : "t",
      id: i.row.id,
    }));
    expect(got).toEqual(wanted);
    expect(got.map((g) => g.id)).not.toContain(stranger.id);

    // DTOs: a Fazer transfer exposes only username/avatar, never wallet addresses.
    const view = { viewerId: me.id, site: SITE, claimSecret: SECRET };
    const transferItem = page1.items.find((i) => i.kind === "transfer" && i.row.id === tIn.id);
    expect(transferItem).toBeDefined();
    if (transferItem?.kind !== "transfer") throw new Error("transfer missing from page");
    const dto = toTransferResponse(transferItem.row, me.id);
    expect(dto).toMatchObject({ route: "fazer", direction: "received", fee: "0", peer: { username: "bob" } });
    expect(dto).not.toHaveProperty("senderAddress");
    expect(dto).not.toHaveProperty("recipientAddress");
    expect(dto).not.toHaveProperty("claimUrl");

    // A received direct payment names the sender's Fazer profile, not a guessed social account.
    const received = page1.items.find((i) => i.kind === "payment" && i.row.id === directIn.id);
    if (received?.kind !== "payment") throw new Error("received payment missing from page");
    const receivedDto = toPaymentResponse(received.row, view);
    expect(receivedDto.peer).toMatchObject({ username: "bob" });
    expect(receivedDto.counterparty).toBeNull();

    // A wallet send is the viewer's own row: it names the chain and the recipient address, no peer.
    const walletItem = page1.items.find((i) => i.kind === "wallet" && i.row.id === walletOut.id);
    if (walletItem?.kind !== "wallet") throw new Error("wallet send missing from page");
    const walletDto = toWalletResponse(walletItem.row);
    expect(walletDto).toMatchObject({
      route: "wallet",
      direction: "sent",
      status: "completed",
      chain: "base",
      to: walletOut.toAddress,
      counterparty: null,
      peer: null,
      fee: "0",
    });
    expect(walletDto).not.toHaveProperty("fromAddress");
  });

  it("has no silent cap past 50 rows", async () => {
    const me = await account("dana");
    const bob = await account("erin");
    for (let i = 0; i < 55; i++) {
      await insertPayment({ senderUserId: i % 2 ? bob.id : me.id, recipientUserId: i % 2 ? me.id : bob.id, route: "direct", status: "completed", at: i });
    }
    const page6 = await pagedHistory(t.db, me.id, 6, 10);
    expect(page6.total).toBe(55);
    expect(page6.items).toHaveLength(5);
  });
});
