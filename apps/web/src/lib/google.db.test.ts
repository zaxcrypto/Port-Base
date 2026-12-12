import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Address, Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, expect, it } from "vitest";
import { accounts, identities, payments, users } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import { USDC_ADDRESS } from "./chain";
import { listClaimable, requestClaim, type ClaimDeps } from "./claims";
import { recipientKey } from "./escrow";
import { ensureUserGoogleIdentity, googleEmailAccountId } from "./google";

const ESCROW = "0x00000000000000000000000000000000000e5c20" as Address;
const SIGNER = privateKeyToAccount(`0x${"ab".repeat(32)}`);
const NOW = new Date("2026-10-10T06:00:00.000Z");
const DEST = "0x000000000000000000000000000000000000B0b0" as Address;

describeDb("google identity & claims", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    t = await freshDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });

  const deps = (): ClaimDeps => ({ signer: SIGNER, escrow: ESCROW, now: () => NOW });

  async function makeUser(email: string, emailVerified: boolean, withGoogleAccount: boolean) {
    const id = randomUUID();
    await t.db.insert(users).values({ id, name: "G", email, emailVerified });
    if (withGoogleAccount) {
      await t.db.insert(accounts).values({
        id: randomUUID(),
        accountId: `sub-${id}`,
        providerId: "google",
        userId: id,
      });
    }
    return id;
  }

  const identityRows = (userId: string) =>
    t.db.select().from(identities).where(eq(identities.userId, userId));

  it("inserts a google identity for a verified user with a google sign-in account", async () => {
    const userId = await makeUser("verified.user@gmail.com", true, true);
    const result = await ensureUserGoogleIdentity(t.db, userId);
    expect(result).toEqual({
      accountId: googleEmailAccountId("verified.user@gmail.com"),
      username: "verified.user@gmail.com",
    });
    const rows = await identityRows(userId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ platform: "google", accountId: result!.accountId });
  });

  it("inserts nothing for a user without a google account row", async () => {
    const userId = await makeUser("no.google.acct@gmail.com", true, false);
    expect(await ensureUserGoogleIdentity(t.db, userId)).toBeNull();
    expect(await identityRows(userId)).toHaveLength(0);
  });

  it("inserts nothing when emailVerified is false, even with a google account row", async () => {
    const userId = await makeUser("unverified.user@gmail.com", false, true);
    expect(await ensureUserGoogleIdentity(t.db, userId)).toBeNull();
    expect(await identityRows(userId)).toHaveLength(0);
  });

  let depositId = 7000n;
  /** An escrowed payment to a Google email, as `createPayment` stores it. */
  async function escrowedToGoogle(email: string) {
    const sender = randomUUID();
    await t.db.insert(users).values({ id: sender, name: "S", email: `${sender}@example.com` });
    const accountId = googleEmailAccountId(email);
    const salt = `0x${randomUUID().replaceAll("-", "").padEnd(64, "0")}` as Hex;
    const [row] = await t.db
      .insert(payments)
      .values({
        id: randomUUID(),
        senderUserId: sender,
        idempotencyKey: randomUUID(),
        requestFingerprint: `h|${randomUUID()}`,
        recipientPlatform: "google",
        recipientAccountId: accountId,
        recipientHandle: email,
        route: "escrow",
        status: "held",
        tokenAddress: USDC_ADDRESS.toLowerCase(),
        amountUnits: 25_000_000n,
        feeUnits: 200_000n,
        escrowSalt: salt,
        escrowRecipientKey: recipientKey("google", accountId, salt),
        escrowDepositId: depositId++,
        refundDays: 30,
        expiresAt: new Date(NOW.getTime() + 20 * 24 * 60 * 60 * 1000),
      })
      .returning();
    return row;
  }

  it("binds Google claims to the exact canonical email, not just the hashed account ID", async () => {
    // A payment sent to a@gmail.com; simulate a colliding claimer whose proven email is b@gmail.com
    // by reusing the payment's accountId (a 63-bit preimage collision would produce exactly this).
    const row = await escrowedToGoogle("a@gmail.com");
    const collider = { platform: "google" as const, accountId: row.recipientAccountId, username: "b@gmail.com" };

    expect(await listClaimable(t.db, collider, NOW)).toHaveLength(0);
    expect(
      await requestClaim(t.db, deps(), { ...collider, paymentId: row.id, to: DEST }),
    ).toEqual({ ok: false, reason: "not_found" });

    // The real owner, same accountId, matching email, still lists and signs.
    const owner = { platform: "google" as const, accountId: row.recipientAccountId, username: "A+tag@googlemail.com" };
    expect((await listClaimable(t.db, owner, NOW)).map((p) => p.id)).toEqual([row.id]);
    const res = await requestClaim(t.db, deps(), { ...owner, paymentId: row.id, to: DEST });
    expect(res.ok).toBe(true);
  });
});
