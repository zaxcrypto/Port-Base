import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, expect, it } from "vitest";
import { farcasterSignIns, identities, payments, settings, users, wallets } from "./schema";
import { describeDb, freshDatabase, MIGRATIONS_FOLDER, pgCode } from "./testing";

type Fresh = Awaited<ReturnType<typeof freshDatabase>>;

const USDC = "0x3600000000000000000000000000000000000000";
const SALT = `0x${"11".repeat(32)}`;
const KEY = `0x${"22".repeat(32)}`;

describeDb("database schema", () => {
  let t: Fresh;
  beforeAll(async () => {
    t = await freshDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });

  async function user() {
    const id = randomUUID();
    await t.db.insert(users).values({ id, name: "Test", email: `${id}@example.com` });
    return id;
  }

  const escrowPayment = (senderUserId: string, over: Partial<typeof payments.$inferInsert> = {}) => ({
    senderUserId,
    idempotencyKey: randomUUID(),
    requestFingerprint: "newuser|25000000",
    recipientAccountId: "1712345678901234567",
    recipientHandle: "newuser",
    route: "escrow" as const,
    status: "pending" as const,
    tokenAddress: USDC,
    amountUnits: 25_000_000n,
    escrowSalt: SALT,
    escrowRecipientKey: KEY,
    refundDays: 30,
    expiresAt: new Date("2026-11-09T06:00:00Z"),
    ...over,
  });

  const directPayment = (senderUserId: string, recipientUserId: string, over: Partial<typeof payments.$inferInsert> = {}) => ({
    senderUserId,
    idempotencyKey: randomUUID(),
    requestFingerprint: "jack|10000000",
    recipientAccountId: "12",
    recipientHandle: "jack",
    recipientUserId,
    route: "direct" as const,
    status: "pending" as const,
    tokenAddress: USDC,
    amountUnits: 10_000_000n,
    ...over,
  });

  const rejects = async (p: Promise<unknown>, code: string) => {
    const err = await p.then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err, "expected the database to reject this").toBeDefined();
    expect(pgCode(err)).toBe(code);
  };

  it("re-running migrations on a migrated database changes nothing", async () => {
    await expect(migrate(t.db, { migrationsFolder: MIGRATIONS_FOLDER })).resolves.toBeUndefined();
  });

  // --- money -------------------------------------------------------------------------------------

  it("round-trips amounts as exact bigints, beyond 64 bits", async () => {
    const sender = await user();
    const big = 2n ** 200n + 1n;
    const [row] = await t.db.insert(payments).values(escrowPayment(sender, { amountUnits: big })).returning();
    expect(row.amountUnits).toBe(big);
    expect(typeof row.amountUnits).toBe("bigint");
  });

  it("rejects zero and negative amounts", async () => {
    const sender = await user();
    await rejects(t.db.insert(payments).values(escrowPayment(sender, { amountUnits: 0n })), "23514");
    await rejects(t.db.insert(payments).values(escrowPayment(sender, { amountUnits: -1n })), "23514");
  });

  it("rejects a negative fee", async () => {
    const sender = await user();
    await rejects(t.db.insert(payments).values(escrowPayment(sender, { feeUnits: -1n })), "23514");
  });

  // --- idempotency -------------------------------------------------------------------------------

  it("allows one payment per sender and idempotency key", async () => {
    const sender = await user();
    const other = await user();
    const key = randomUUID();
    await t.db.insert(payments).values(escrowPayment(sender, { idempotencyKey: key }));
    await rejects(t.db.insert(payments).values(escrowPayment(sender, { idempotencyKey: key })), "23505");
    await expect(t.db.insert(payments).values(escrowPayment(other, { idempotencyKey: key }))).resolves.toBeDefined();
  });

  // --- route and status rules ------------------------------------------------------------------

  it("requires a salt, recipient key and expiry on escrow payments", async () => {
    const sender = await user();
    await rejects(t.db.insert(payments).values(escrowPayment(sender, { escrowSalt: null })), "23514");
    await rejects(t.db.insert(payments).values(escrowPayment(sender, { escrowRecipientKey: null })), "23514");
    await rejects(t.db.insert(payments).values(escrowPayment(sender, { expiresAt: null })), "23514");
  });

  it("requires a refund time of 1 to 30 days on escrow payments, and none on direct ones", async () => {
    const sender = await user();
    const recipient = await user();
    for (const refundDays of [null, 0, 31]) {
      await rejects(t.db.insert(payments).values(escrowPayment(sender, { refundDays })), "23514");
    }
    const [row] = await t.db.insert(payments).values(escrowPayment(sender, { refundDays: 1, replyClaim: true })).returning();
    expect(row).toMatchObject({ refundDays: 1, replyClaim: true });
    await rejects(t.db.insert(payments).values(directPayment(sender, recipient, { refundDays: 7 })), "23514");
    await rejects(t.db.insert(payments).values(directPayment(sender, recipient, { replyClaim: true })), "23514");
  });

  it("knows only X and Farcaster recipients, and offers claim by reply only to X ones", async () => {
    const sender = await user();
    await t.db.insert(payments).values(escrowPayment(sender, { recipientPlatform: "farcaster" }));
    await rejects(t.db.insert(payments).values(escrowPayment(sender, { recipientPlatform: "bluesky" as "x" })), "23514");
    await rejects(t.db.insert(payments).values(escrowPayment(sender, { recipientPlatform: "farcaster", replyClaim: true })), "23514");
    await t.db.insert(payments).values(escrowPayment(sender, { replyClaim: true }));
  });

  it("rejects malformed salts and recipient keys", async () => {
    const sender = await user();
    await rejects(t.db.insert(payments).values(escrowPayment(sender, { escrowSalt: "0x1234" })), "23514");
    await rejects(t.db.insert(payments).values(escrowPayment(sender, { escrowRecipientKey: KEY.toUpperCase() })), "23514");
  });

  it("keeps direct payments out of escrow states and fields", async () => {
    const sender = await user();
    const recipient = await user();
    await expect(t.db.insert(payments).values(directPayment(sender, recipient))).resolves.toBeDefined();
    await rejects(t.db.insert(payments).values(directPayment(sender, recipient, { status: "held" })), "23514");
    await rejects(t.db.insert(payments).values(directPayment(sender, recipient, { escrowSalt: SALT })), "23514");
    await rejects(t.db.insert(payments).values(directPayment(sender, recipient, { expiresAt: new Date() })), "23514");
  });

  it("requires a recipient account on direct payments", async () => {
    const sender = await user();
    const recipient = await user();
    await rejects(t.db.insert(payments).values(directPayment(sender, recipient, { recipientUserId: null })), "23514");
  });

  it("rejects an unknown route or status", async () => {
    const sender = await user();
    // @ts-expect-error -- the database must refuse what the types already forbid
    await rejects(t.db.insert(payments).values(escrowPayment(sender, { route: "other" })), "23514");
    // @ts-expect-error -- as above
    await rejects(t.db.insert(payments).values(escrowPayment(sender, { status: "paid" })), "23514");
  });

  it("rejects an escrow status that direct payments use", async () => {
    const sender = await user();
    await rejects(t.db.insert(payments).values(escrowPayment(sender, { status: "completed" })), "23514");
  });

  it("requires an on-chain deposit ID once funds are held, claimed or refunded", async () => {
    const sender = await user();
    await rejects(t.db.insert(payments).values(escrowPayment(sender, { status: "held" })), "23514");
    await expect(t.db.insert(payments).values(escrowPayment(sender, { status: "held", escrowDepositId: 1n }))).resolves.toBeDefined();
  });

  it("never records the same deposit of one escrow twice, while another escrow may reuse its ID", async () => {
    const sender = await user();
    const escrow = "0x00000000000000000000000000000000000e5c20";
    await t.db.insert(payments).values(escrowPayment(sender, { status: "held", escrowAddress: escrow, escrowDepositId: 77n }));
    await rejects(t.db.insert(payments).values(escrowPayment(sender, { status: "held", escrowAddress: escrow, escrowDepositId: 77n })), "23505");
    // Deposit IDs restart in every escrow, so a redeployed escrow's deposit 77 is a different deposit.
    await t.db.insert(payments).values(escrowPayment(sender, { status: "held", escrowAddress: "0x00000000000000000000000000000000000e5c21", escrowDepositId: 77n }));
    await rejects(t.db.insert(payments).values(escrowPayment(sender, { escrowAddress: "0x00000000000000000000000000000000000E5C21" })), "23514");
  });

  it("requires a destination on claimed payments", async () => {
    const sender = await user();
    await rejects(t.db.insert(payments).values(escrowPayment(sender, { status: "claimed", escrowDepositId: 2n })), "23514");
    await expect(
      t.db
        .insert(payments)
        .values(escrowPayment(sender, { status: "claimed", escrowDepositId: 3n, claimedTo: `0x${"ab".repeat(20)}` })),
    ).resolves.toBeDefined();
  });

  it("rejects a non-numeric recipient X user ID and malformed addresses", async () => {
    const sender = await user();
    await rejects(t.db.insert(payments).values(escrowPayment(sender, { recipientAccountId: "newuser" })), "23514");
    await rejects(t.db.insert(payments).values(escrowPayment(sender, { tokenAddress: "0x36" })), "23514");
  });

  it("keeps claim-link token hashes unique", async () => {
    const sender = await user();
    const hash = "a".repeat(64);
    await t.db.insert(payments).values(escrowPayment(sender, { claimTokenHash: hash }));
    await rejects(t.db.insert(payments).values(escrowPayment(sender, { claimTokenHash: hash })), "23505");
  });

  it("will not delete a user who has payments", async () => {
    const sender = await user();
    await t.db.insert(payments).values(escrowPayment(sender));
    // onDelete: "restrict" raises restrict_violation (23001), not foreign_key_violation - either way the delete is refused.
    await rejects(t.db.delete(users).where(eq(users.id, sender)), "23001");
  });

  // --- wallets -----------------------------------------------------------------------------------

  const wallet = (userId: string, over: Partial<typeof wallets.$inferInsert> = {}) => ({
    userId,
    circleWalletId: randomUUID(),
    circleIdempotencyKey: randomUUID(),
    address: `0x${randomUUID().replaceAll("-", "").padEnd(40, "0")}`,
    ...over,
  });

  it("gives each user at most one wallet", async () => {
    const id = await user();
    await t.db.insert(wallets).values(wallet(id));
    await rejects(t.db.insert(wallets).values(wallet(id)), "23505");
  });

  it("never shares a wallet address or Circle wallet between users", async () => {
    const [a, b] = [await user(), await user()];
    const first = wallet(a);
    await t.db.insert(wallets).values(first);
    await rejects(t.db.insert(wallets).values(wallet(b, { address: first.address })), "23505");
    await rejects(t.db.insert(wallets).values(wallet(b, { circleWalletId: first.circleWalletId })), "23505");
  });

  it("stores wallet addresses in lowercase only, so lookups cannot miss", async () => {
    const id = await user();
    await rejects(t.db.insert(wallets).values(wallet(id, { address: `0x${"AB".repeat(20)}` })), "23514");
  });

  // --- linked accounts ---------------------------------------------------------------------------

  it("links an account to only one active Fazer user, and a user to only one account per platform", async () => {
    const [a, b] = [await user(), await user()];
    const [link] = await t.db.insert(identities).values({ userId: a, platform: "x", accountId: "4242", username: "alice" }).returning();
    await rejects(t.db.insert(identities).values({ userId: b, platform: "x", accountId: "4242", username: "alice" }), "23505");
    await rejects(t.db.insert(identities).values({ userId: a, platform: "x", accountId: "5252", username: "two" }), "23505");

    // After unlinking, another user may link it.
    await t.db.update(identities).set({ unlinkedAt: new Date() }).where(eq(identities.id, link.id));
    await expect(t.db.insert(identities).values({ userId: b, platform: "x", accountId: "4242", username: "alice" })).resolves.toBeDefined();
  });

  it("keeps platforms apart: the same number on X and on Farcaster are two accounts, and one user may link both", async () => {
    const [a, b] = [await user(), await user()];
    await t.db.insert(identities).values({ userId: a, platform: "x", accountId: "3", username: "x3" });
    await expect(t.db.insert(identities).values({ userId: b, platform: "farcaster", accountId: "3", username: "dwr" })).resolves.toBeDefined();
    await expect(t.db.insert(identities).values({ userId: a, platform: "farcaster", accountId: "77", username: "f77" })).resolves.toBeDefined();
  });

  it("rejects an account keyed by a username instead of its numeric ID, or on a platform Fazer doesn't know", async () => {
    const id = await user();
    await rejects(t.db.insert(identities).values({ userId: id, platform: "x", accountId: "alice", username: "alice" }), "23514");
    await rejects(
      t.db.insert(identities).values({ userId: id, platform: "myspace" as "x", accountId: "1", username: "tom" }),
      "23514",
    );
  });

  // --- Farcaster sign-ins -----------------------------------------------------------------------

  it("binds a link sign-in to a Fazer user and a claim sign-in to a claim page, and never mixes them", async () => {
    const id = await user();
    const signIn = (over: Partial<typeof farcasterSignIns.$inferInsert>) => ({
      cookieHash: randomBytes(32).toString("hex"),
      nonce: "a".repeat(32),
      channelToken: "channel",
      expiresAt: new Date(Date.now() + 600_000),
      ...over,
    });
    await expect(t.db.insert(farcasterSignIns).values(signIn({ returnPath: "/claim" }))).resolves.toBeDefined();
    await expect(t.db.insert(farcasterSignIns).values(signIn({ purpose: "link", userId: id }))).resolves.toBeDefined();
    for (const bad of [
      { purpose: "link" as const, userId: id, returnPath: "/claim" },
      { purpose: "link" as const },
      { purpose: "claim" as const, userId: id, returnPath: "/claim" },
      { returnPath: null },
      { returnPath: "/wallet" },
    ]) {
      await rejects(t.db.insert(farcasterSignIns).values(signIn(bad)), "23514");
    }
  });

  // --- settings ----------------------------------------------------------------------------------

  it("stores per-user limits and rejects negative ones", async () => {
    const id = await user();
    const [row] = await t.db
      .insert(settings)
      .values({ userId: id, dailyLimitUnits: 500_000_000n, passkeyThresholdUnits: 50_000_000n })
      .returning();
    expect(row.dailyLimitUnits).toBe(500_000_000n);
    const other = await user();
    await rejects(
      t.db.insert(settings).values({ userId: other, dailyLimitUnits: -1n, passkeyThresholdUnits: 0n }),
      "23514",
    );
  });
});
