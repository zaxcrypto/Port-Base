import { randomUUID } from "node:crypto";
import type { Hex } from "viem";
import { afterAll, beforeAll, expect, it } from "vitest";
import { payments, users } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import { USDC_ADDRESS } from "./chain";
import { decodeClaimCursor, listClaimableEnrichedPage, type ClaimCursor } from "./claims";
import { recipientKey } from "./escrow";

const NOW = new Date("2027-01-01T06:00:00.000Z");
const X_ACCOUNT = "9988776655";

describeDb("claim-check keyset pagination", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  let sender: string;
  beforeAll(async () => {
    t = await freshDatabase();
    sender = randomUUID();
    await t.db.insert(users).values({ id: sender, name: "S", email: `${sender}@example.com` });
  });
  afterAll(async () => {
    await t?.drop();
  });

  let depositId = 900_000n;
  async function escrowed(xUserId: string, over: Partial<typeof payments.$inferInsert> = {}) {
    const id = randomUUID();
    const platform = over.recipientPlatform ?? "x";
    const salt = `0x${randomUUID().replaceAll("-", "").padEnd(64, "0")}` as Hex;
    const [row] = await t.db
      .insert(payments)
      .values({
        id,
        senderUserId: sender,
        idempotencyKey: randomUUID(),
        requestFingerprint: `h|${id}`,
        recipientAccountId: xUserId,
        recipientHandle: "newuser",
        route: "escrow",
        status: "held",
        tokenAddress: USDC_ADDRESS.toLowerCase(),
        amountUnits: 25_000_000n,
        feeUnits: 200_000n,
        escrowSalt: salt,
        escrowRecipientKey: recipientKey(platform, xUserId, salt),
        escrowDepositId: depositId++,
        refundDays: 30,
        expiresAt: new Date(NOW.getTime() + 20 * 24 * 60 * 60 * 1000),
        claimTokenHash: null,
        ...over,
      })
      .returning();
    return row;
  }

  it("pages 35 held testnet escrows 30+5 with zero duplicates across a same-timestamp boundary", async () => {
    // Row ids are random UUIDs, so same-timestamp ties break on id DESC - the exact ordering the
    // keyset predicate must follow. Three ties straddle the page-1/page-2 boundary (positions
    // 29/30/31), and a mainnet twin proves mode isolation across both pages.
    const boundary = new Date("2026-12-20T12:00:00.000Z");
    const created: { id: string; createdAt: Date }[] = [];
    for (let i = 0; i < 35; i += 1) {
      // Sorted positions 29, 30 and 31 share one timestamp, so the tie lands on the page edge.
      const createdAt =
        i < 3
          ? boundary
          : i < 32
            ? new Date(boundary.getTime() + (32 - i) * 60_000)
            : new Date(boundary.getTime() - (i - 31) * 60_000);
      const row = await escrowed(X_ACCOUNT, { networkMode: "testnet", createdAt });
      created.push({ id: row.id, createdAt });
    }
    const mainnet = await escrowed(X_ACCOUNT, { networkMode: "mainnet" });

    const account = { platform: "x" as const, accountId: X_ACCOUNT };
    const opts = { includePrivate: false, networkMode: "testnet" as const, limit: 30, now: NOW };

    const page1 = await listClaimableEnrichedPage(t.db, account, opts);
    expect(page1.payments).toHaveLength(30);
    expect(page1.hasMore).toBe(true);
    expect(typeof page1.nextCursor).toBe("string");
    const cursor: ClaimCursor | null = decodeClaimCursor(page1.nextCursor!);
    expect(cursor).not.toBeNull();

    const page2 = await listClaimableEnrichedPage(t.db, account, { ...opts, cursor });
    expect(page2.payments).toHaveLength(5);
    expect(page2.hasMore).toBe(false);
    expect(page2.nextCursor).toBeNull();

    const all = [...page1.payments, ...page2.payments];
    const allIds = all.map((p) => p.id);
    expect(all).toHaveLength(35);
    expect(new Set(allIds).size).toBe(35);

    for (const { id } of created) expect(allIds).toContain(id);
    expect(allIds).not.toContain(mainnet.id);

    // Exact (created_at DESC, id DESC) ordering across both pages: the enriched rows only expose
    // createdAt, so rebuild the expected order from the inserted rows and compare id sequences.
    const expected = [...created].sort((a, b) => {
      const byTime = b.createdAt.getTime() - a.createdAt.getTime();
      return byTime !== 0 ? byTime : a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
    });
    expect(allIds).toEqual(expected.map((r) => r.id));
  });
});
