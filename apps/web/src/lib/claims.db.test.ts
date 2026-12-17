import { createHash, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { recoverTypedDataAddress, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { payments, users } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import { chainForMode, USDC_ADDRESS } from "./chain";
import { hashPassword } from "better-auth/crypto";
import { claimableView, claimLinkSummary, CLAIM_SAFETY_MARGIN_MS, isUsernameBoundPayment, listClaimable, requestClaim, type ClaimDeps } from "./claims";
import { claimDomain, claimTypes, recipientKey } from "./escrow";
import { telegramUsernameAccountId } from "./telegram";
import { linkedIdentities, linkIdentity, unlinkIdentity } from "./identities";
import { claimToken } from "./payments";

const ESCROW = "0x00000000000000000000000000000000000e5c20" as Address;
const SIGNER = privateKeyToAccount(`0x${"ab".repeat(32)}`);
const SECRET = "claim-link-secret-for-tests-0123456789";
const NOW = new Date("2026-10-10T06:00:00.000Z");
const DEST = "0x000000000000000000000000000000000000B0b0" as Address;

describeDb("claims", () => {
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

  const deps = (over: Partial<ClaimDeps> = {}): ClaimDeps => ({ signer: SIGNER, escrow: ESCROW, now: () => NOW, ...over });

  let depositId = 100n;
  /** An escrowed payment for an X user (or, with recipientPlatform, a Farcaster FID), in the given state. */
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

  it("lists the held payments waiting for an X account, and nothing else", async () => {
    const mine = await escrowed("1111");
    await escrowed("2222");
    await escrowed("1111", { status: "pending", escrowDepositId: null });
    const claimed = await escrowed("1111", { status: "claimed", claimedTo: DEST.toLowerCase() });
    const closing = await escrowed("1111", { expiresAt: new Date(NOW.getTime() + CLAIM_SAFETY_MARGIN_MS - 1) });

    const ids = (await listClaimable(t.db, { platform: "x", accountId: "1111" }, NOW)).map((p) => p.id);
    expect(ids).toContain(mine.id);
    expect(ids).not.toContain(claimed.id);
    expect(ids).not.toContain(closing.id);
    expect(ids).toHaveLength(1);
  });

  it("keeps X and Farcaster apart: each claims only what was sent to its own platform, even with the same number", async () => {
    const toX = await escrowed("4141");
    const toFid = await escrowed("4141", { recipientPlatform: "farcaster", recipientHandle: "alice" });

    expect((await listClaimable(t.db, { platform: "x", accountId: "4141" }, NOW)).map((p) => p.id)).toEqual([toX.id]);
    expect((await listClaimable(t.db, { platform: "farcaster", accountId: "4141" }, NOW)).map((p) => p.id)).toEqual([toFid.id]);

    // An X session can't claim the FID's payment, nor a Farcaster session the X account's.
    expect(await requestClaim(t.db, deps(), { platform: "x", accountId: "4141", paymentId: toFid.id, to: DEST })).toEqual({ ok: false, reason: "not_found" });
    expect(await requestClaim(t.db, deps(), { platform: "farcaster", accountId: "4141", paymentId: toX.id, to: DEST })).toEqual({
      ok: false,
      reason: "not_found",
    });

    const result = await requestClaim(t.db, deps(), { platform: "farcaster", accountId: "4141", paymentId: toFid.id, to: DEST });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Signed for the Farcaster key, the one the deposit was made under.
    expect(result.claim.recipient).toBe(recipientKey("farcaster", "4141", toFid.escrowSalt as Hex));
  });

  it("claims for a linked account as linking recorded it: its platform, its ID and its age then, and never once unlinked", async () => {
    const userId = randomUUID();
    const someoneElse = randomUUID();
    await t.db.insert(users).values([
      { id: userId, name: "L", email: `${userId}@example.com` },
      { id: someoneElse, name: "O", email: `${someoneElse}@example.com` },
    ]);
    const old = new Date("2011-01-25T18:44:36.000Z");
    const young = new Date(NOW.getTime() - 24 * 60 * 60 * 1000);
    await linkIdentity(t.db, userId, "github", { accountId: "583231", username: "octocat", accountCreatedAt: old });
    await linkIdentity(t.db, userId, "x", { accountId: "5151", username: "fresh", accountCreatedAt: young });
    const toGitHub = await escrowed("583231", { recipientPlatform: "github", recipientHandle: "octocat" });
    const toX = await escrowed("5151");

    const linked = await linkedIdentities(t.db, userId);
    expect([...linked].sort((a, b) => a.platform.localeCompare(b.platform))).toEqual([
      { platform: "github", accountId: "583231", username: "octocat", accountCreatedAt: old },
      { platform: "x", accountId: "5151", username: "fresh", accountCreatedAt: young },
    ]);
    expect(await linkedIdentities(t.db, someoneElse)).toEqual([]);
    const github = linked.find((a) => a.platform === "github")!;
    expect((await listClaimable(t.db, github, NOW)).map((p) => p.id)).toEqual([toGitHub.id]);

    // The age rule goes by the age recorded at link time, as it would after a sign-in.
    const policy = { minAccountAgeDays: 7, maxClaimsPerDay: 10 };
    const x = linked.find((a) => a.platform === "x")!;
    expect(await requestClaim(t.db, deps({ policy }), { ...x, paymentId: toX.id, to: DEST })).toEqual({ ok: false, reason: "account_too_new" });
    expect((await requestClaim(t.db, deps({ policy }), { ...github, paymentId: toGitHub.id, to: DEST })).ok).toBe(true);

    await unlinkIdentity(t.db, userId, "x");
    expect((await linkedIdentities(t.db, userId)).map((a) => a.platform)).toEqual(["github"]);
  });

  it("refuses a Farcaster payment whose stored key was made for X", async () => {
    // Recorded as a Farcaster payment, but its escrow key is the X account's: the deposit can't be claimed with this FID.
    const salt = `0x${"33".repeat(32)}` as Hex;
    const row = await escrowed("4242", { recipientPlatform: "farcaster", recipientHandle: "alice", escrowSalt: salt, escrowRecipientKey: recipientKey("x", "4242", salt) });
    expect(await requestClaim(t.db, deps(), { platform: "farcaster", accountId: "4242", paymentId: row.id, to: DEST })).toEqual({ ok: false, reason: "not_found" });
  });

  it("summarises a claim link by its token, without needing to sign in", async () => {
    const id = randomUUID();
    const row = await escrowed("3333", { id, claimTokenHash: createHash("sha256").update(claimToken(id, SECRET)).digest("hex") });
    expect(await claimLinkSummary(t.db, claimToken(id, SECRET))).toMatchObject({
      paymentId: row.id,
      platform: "x",
      handle: "newuser",
      status: "held",
      amountUnits: 25_000_000n,
      feeUnits: 200_000n,
    });
    expect(await claimLinkSummary(t.db, "x".repeat(43))).toBeNull();
    expect(await claimLinkSummary(t.db, "not-a-token")).toBeNull();
  });

  it("signs a claim the escrow will accept: this deposit, this recipient key, this destination, a 15-minute deadline", async () => {
    const row = await escrowed("4444");
    const result = await requestClaim(t.db, deps(), { platform: "x", accountId: "4444", paymentId: row.id, to: DEST });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const deadline = BigInt(Math.floor(NOW.getTime() / 1000) + 15 * 60);
    expect(result.claim).toMatchObject({ depositId: row.escrowDepositId, recipient: row.escrowRecipientKey, to: DEST.toLowerCase(), deadline });

    const recovered = await recoverTypedDataAddress({
      domain: claimDomain(ESCROW, chainForMode(row.networkMode).id),
      types: claimTypes,
      primaryType: "Claim",
      message: { depositId: row.escrowDepositId!, recipient: row.escrowRecipientKey as Hex, to: DEST.toLowerCase() as Address, deadline },
      signature: result.claim.signature,
    });
    expect(recovered).toBe(SIGNER.address);

    const [stored] = await t.db.select().from(payments).where(eq(payments.id, row.id));
    expect(stored).toMatchObject({ claimedTo: DEST.toLowerCase(), claimSignature: result.claim.signature, status: "held" });
  });

  it("returns the same claim when asked again for the same destination, and refuses a second destination while it is live", async () => {
    const row = await escrowed("5555");
    const first = await requestClaim(t.db, deps(), { platform: "x", accountId: "5555", paymentId: row.id, to: DEST });
    const again = await requestClaim(t.db, deps({ now: () => new Date(NOW.getTime() + 60_000) }), { platform: "x", accountId: "5555", paymentId: row.id, to: DEST });
    expect(first.ok && again.ok && again.claim.signature === first.claim.signature).toBe(true);

    const other = "0x000000000000000000000000000000000000c0c0" as Address;
    expect(await requestClaim(t.db, deps(), { platform: "x", accountId: "5555", paymentId: row.id, to: other })).toEqual({ ok: false, reason: "claim_in_progress" });

    // Once the first claim's deadline has passed, the owner may choose another destination.
    const later = deps({ now: () => new Date(NOW.getTime() + 16 * 60 * 1000) });
    const switched = await requestClaim(t.db, later, { platform: "x", accountId: "5555", paymentId: row.id, to: other });
    expect(switched.ok && switched.claim.to).toBe(other.toLowerCase());
  });

  it("refuses a payment for another X account as if it did not exist", async () => {
    const row = await escrowed("6666");
    expect(await requestClaim(t.db, deps(), { platform: "x", accountId: "6667", paymentId: row.id, to: DEST })).toEqual({ ok: false, reason: "not_found" });
    expect(await requestClaim(t.db, deps(), { platform: "x", accountId: "6666", paymentId: "not-a-uuid", to: DEST })).toEqual({ ok: false, reason: "not_found" });
  });

  it("refuses a payment that is not held", async () => {
    for (const over of [{ status: "pending" as const, escrowDepositId: null }, { status: "claimed" as const, claimedTo: DEST.toLowerCase() }, { status: "refunded" as const }]) {
      const row = await escrowed("7777", over);
      expect(await requestClaim(t.db, deps(), { platform: "x", accountId: "7777", paymentId: row.id, to: DEST }), over.status).toEqual({ ok: false, reason: "not_claimable" });
    }
  });

  it("refuses a claim too close to the refund window, so it can never race a refund", async () => {
    const row = await escrowed("8888", { expiresAt: new Date(NOW.getTime() + CLAIM_SAFETY_MARGIN_MS - 1) });
    expect(await requestClaim(t.db, deps(), { platform: "x", accountId: "8888", paymentId: row.id, to: DEST })).toEqual({ ok: false, reason: "claim_window_closing" });
  });

  it("refuses the zero address, the escrow itself, the USDC contract and malformed addresses", async () => {
    const row = await escrowed("9999");
    for (const to of ["0x0000000000000000000000000000000000000000", ESCROW, USDC_ADDRESS, "0x1234", "not an address"]) {
      expect(await requestClaim(t.db, deps(), { platform: "x", accountId: "9999", paymentId: row.id, to: to as Address }), to).toEqual({ ok: false, reason: "invalid_destination" });
    }
  });

  it("refuses to sign if the stored recipient key does not match the X account", async () => {
    const row = await escrowed("1212", { escrowRecipientKey: `0x${"de".repeat(32)}` });
    expect(await requestClaim(t.db, deps(), { platform: "x", accountId: "1212", paymentId: row.id, to: DEST })).toEqual({ ok: false, reason: "not_found" });
  });

  // --- abuse checks (#28) ----------------------------------------------------------------------------

  const DAY = 24 * 60 * 60 * 1000;
  const old = new Date(NOW.getTime() - 400 * DAY);

  it("refuses a claim from an X account younger than the minimum age, and one whose age is unknown", async () => {
    const policy = { minAccountAgeDays: 7, maxClaimsPerDay: 10 };
    const young = await escrowed("1313");
    expect(
      await requestClaim(t.db, deps({ policy }), { platform: "x", accountId: "1313", paymentId: young.id, to: DEST, accountCreatedAt: new Date(NOW.getTime() - 2 * DAY) }),
    ).toEqual({ ok: false, reason: "account_too_new" });
    expect(await requestClaim(t.db, deps({ policy }), { platform: "x", accountId: "1313", paymentId: young.id, to: DEST, accountCreatedAt: null })).toEqual({
      ok: false,
      reason: "account_too_new",
    });
    const ok = await requestClaim(t.db, deps({ policy }), { platform: "x", accountId: "1313", paymentId: young.id, to: DEST, accountCreatedAt: old });
    expect(ok.ok).toBe(true);
  });

  it("skips the age check for Telegram, which never says how old an account is", async () => {
    const policy = { minAccountAgeDays: 7, maxClaimsPerDay: 10 };
    const row = await escrowed("123456789", { recipientPlatform: "telegram", recipientHandle: "alice" });
    const res = await requestClaim(t.db, deps({ policy }), { platform: "telegram", accountId: "123456789", paymentId: row.id, to: DEST, accountCreatedAt: null });
    expect(res.ok).toBe(true);
  });

  it("skips the age check when the minimum is 0", async () => {
    const row = await escrowed("1414");
    const res = await requestClaim(t.db, deps({ policy: { minAccountAgeDays: 0, maxClaimsPerDay: 10 } }), { platform: "x", accountId: "1414", paymentId: row.id, to: DEST, accountCreatedAt: null });
    expect(res.ok).toBe(true);
  });

  it("limits how many claims one X account can start in a day, and asking again for a live claim does not count", async () => {
    const policy = { minAccountAgeDays: 0, maxClaimsPerDay: 2 };
    const [a, b, c] = [await escrowed("1515"), await escrowed("1515"), await escrowed("1515")];
    expect((await requestClaim(t.db, deps({ policy }), { platform: "x", accountId: "1515", paymentId: a.id, to: DEST })).ok).toBe(true);
    expect((await requestClaim(t.db, deps({ policy }), { platform: "x", accountId: "1515", paymentId: a.id, to: DEST })).ok).toBe(true);
    expect((await requestClaim(t.db, deps({ policy }), { platform: "x", accountId: "1515", paymentId: b.id, to: DEST })).ok).toBe(true);
    expect(await requestClaim(t.db, deps({ policy }), { platform: "x", accountId: "1515", paymentId: c.id, to: DEST })).toEqual({ ok: false, reason: "too_many_claims" });

    // A day later the window has moved on.
    const tomorrow = deps({ policy, now: () => new Date(NOW.getTime() + DAY + 60_000) });
    expect((await requestClaim(t.db, tomorrow, { platform: "x", accountId: "1515", paymentId: c.id, to: DEST })).ok).toBe(true);
  });

  it("holds the daily cap when parallel claims race for different payments of one account", async () => {
    const policy = { minAccountAgeDays: 0, maxClaimsPerDay: 1 };
    const rows = await Promise.all([escrowed("1616"), escrowed("1616"), escrowed("1616"), escrowed("1616")]);
    const results = await Promise.all(
      rows.map((row) => requestClaim(t.db, deps({ policy }), { platform: "x", accountId: "1616", paymentId: row.id, to: DEST })),
    );
    // The per-account advisory lock serializes the count check, so exactly one claim signs and
    // the rest read the burst's own first signature in their window count.
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok && r.reason === "too_many_claims")).toHaveLength(3);
  });

  it("does not serialize one platform account against a different account or platform", async () => {
    const policy = { minAccountAgeDays: 0, maxClaimsPerDay: 1 };
    const [x1, x2, fc] = await Promise.all([
      escrowed("1717"),
      escrowed("1818"),
      escrowed("1717", { recipientPlatform: "farcaster" }),
    ]);
    const results = await Promise.all([
      requestClaim(t.db, deps({ policy }), { platform: "x", accountId: "1717", paymentId: x1.id, to: DEST }),
      requestClaim(t.db, deps({ policy }), { platform: "x", accountId: "1818", paymentId: x2.id, to: DEST }),
      requestClaim(t.db, deps({ policy }), { platform: "farcaster", accountId: "1717", paymentId: fc.id, to: DEST }),
    ]);
    expect(results.every((r) => r.ok)).toBe(true);
  });

  it("signs a claim for the escrow its deposit is in, so deposits made before a redeploy stay claimable", async () => {
    const NEW = "0x00000000000000000000000000000000000e5c21" as Address;
    // Recorded before payments kept their escrow: it lives in the previous one.
    const old = await escrowed("6611");
    const fresh = await escrowed("6612", { escrowAddress: NEW });
    const escrows = { escrow: NEW, previousEscrow: ESCROW };
    for (const [row, xUserId, escrow] of [[old, "6611", ESCROW], [fresh, "6612", NEW]] as const) {
      const result = await requestClaim(t.db, deps(escrows), { platform: "x", accountId: xUserId, paymentId: row.id, to: DEST });
      if (!result.ok) throw new Error(result.reason);
      const recovered = await recoverTypedDataAddress({
        domain: claimDomain(escrow, chainForMode(row.networkMode).id),
        types: claimTypes,
        primaryType: "Claim",
        message: { depositId: row.escrowDepositId!, recipient: row.escrowRecipientKey as Hex, to: DEST.toLowerCase() as Address, deadline: result.claim.deadline },
        signature: result.claim.signature,
      });
      expect(recovered).toBe(SIGNER.address);
    }
    // Neither escrow is ever a destination.
    const other = await escrowed("6613");
    expect(await requestClaim(t.db, deps(escrows), { platform: "x", accountId: "6613", paymentId: other.id, to: ESCROW })).toEqual({ ok: false, reason: "invalid_destination" });
  });

  it("refuses the multi-asset escrow, the legacy escrow and any live B20 stock contract as a destination", async () => {
    const row = await escrowed("7701");
    const V2 = "0xB345EEb622aD2295a6fC5622b482c6ac5d84455F" as Address;
    const LEGACY = "0x2dF9C51d9909Faa8b3e33fc1508ea316a1417FF4" as Address;
    const NFLX = "0xb20000000000000000000058B8c947e44011dFE6" as Address;
    // Secondary positive-supply stocks are blocked exactly like primaries: a claim paying "to"
    // any tokenized-stock contract burns the money inside the token itself. These three never
    // appeared in the legacy seed list - before the catalog-driven blocklist they slipped through.
    const RKT = "0xb200000000000000000000000D3176ee4af1102d" as Address;
    vi.stubEnv("ESCROW_LIVE_ADDRESS", LEGACY);
    vi.stubEnv("ESCROW_LIVE_CLAIM_SIGNER_PRIVATE_KEY", `0x${"ab".repeat(32)}`);
    vi.stubEnv("ESCROW_LIVE_DEPLOY_BLOCK", "100");
    vi.stubEnv("ESCROW_V2_LIVE_ADDRESS", V2);
    vi.stubEnv("ESCROW_V2_LIVE_DEPLOY_BLOCK", "200");
    try {
      for (const to of [V2, V2.toLowerCase() as Address, LEGACY, NFLX, RKT, RKT.toLowerCase() as Address]) {
        expect(await requestClaim(t.db, deps(), { platform: "x", accountId: "7701", paymentId: row.id, to }), to).toEqual({ ok: false, reason: "invalid_destination" });
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps a non-USDC held payment on the mode's primary chain: CCTP bridging is USDC-only", async () => {
    const row = await escrowed("7702", {
      tokenAddress: "0x0000000000000000000000000000000000000000",
      tokenSymbol: "ETH",
      tokenDecimals: 18,
      amountUnits: 100_000_000_000_000_000n,
      feeUnits: 0n,
    });
    expect(
      await requestClaim(t.db, deps(), { platform: "x", accountId: "7702", paymentId: row.id, to: DEST, chain: "arbitrum", externalAddress: DEST, networkMode: "mainnet" }),
    ).toEqual({ ok: false, reason: "invalid_destination" });
    const home = await requestClaim(t.db, deps(), { platform: "x", accountId: "7702", paymentId: row.id, to: DEST, networkMode: "mainnet" });
    expect(home.ok).toBe(true);
  });

  it("lists a held payment in its own token's decimals and symbol", async () => {
    await escrowed("7703", {
      tokenAddress: "0xb20000000000000000000058b8c947e44011dfe6",
      tokenSymbol: "NFLX",
      tokenDecimals: 8,
      amountUnits: 123_456_789n,
      feeUnits: 1_234_567n,
    });
    // listClaimable returns raw rows; the API shapes them through claimableView, which is what
    // carries the token-aware decimals and symbol.
    const [row] = await listClaimable(t.db, { platform: "x", accountId: "7703" }, NOW);
    expect(claimableView(row)).toMatchObject({ amount: "1.23456789", fee: "0.01234567", receive: "1.22222222", token: "NFLX" });
  });
});

describeDb("Telegram @username (pseudo ID) claims", () => {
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

  const deps = (): ClaimDeps => ({ signer: SIGNER, escrow: ESCROW, now: () => NOW });
  const pseudo = telegramUsernameAccountId("bea1");

  async function usernameEscrowed(password?: string) {
    const id = randomUUID();
    const salt = `0x${randomUUID().replaceAll("-", "").padEnd(64, "0")}` as Hex;
    const [row] = await t.db
      .insert(payments)
      .values({
        id,
        senderUserId: sender,
        idempotencyKey: randomUUID(),
        requestFingerprint: `h|${id}`,
        recipientPlatform: "telegram",
        recipientAccountId: pseudo,
        recipientHandle: "bea1",
        route: "escrow",
        status: "held",
        tokenAddress: USDC_ADDRESS.toLowerCase(),
        amountUnits: 25_000_000n,
        feeUnits: 200_000n,
        escrowSalt: salt,
        escrowRecipientKey: recipientKey("telegram", pseudo, salt),
        escrowDepositId: BigInt(Math.floor(Math.random() * 1e9)),
        refundDays: 1,
        isPrivate: true,
        expiresAt: new Date(NOW.getTime() + 20 * 60 * 60 * 1000),
        claimTokenHash: null,
        ...(password ? { claimPasswordHash: await hashPassword(password) } : {}),
      })
      .returning();
    return row;
  }

  it("claims a username-bound payment as the pseudo ID, with its password", async () => {
    const row = await usernameEscrowed("open-sesame-9");
    const noPwd = await requestClaim(t.db, deps(), { platform: "telegram", accountId: pseudo, paymentId: row.id, to: DEST });
    expect(noPwd).toEqual({ ok: false, reason: "password_required" });
    const bad = await requestClaim(t.db, deps(), { platform: "telegram", accountId: pseudo, paymentId: row.id, to: DEST, password: "wrong-password" });
    expect(bad).toEqual({ ok: false, reason: "password_invalid", attemptsLeft: 4 });
    const ok = await requestClaim(t.db, deps(), { platform: "telegram", accountId: pseudo, paymentId: row.id, to: DEST, password: "open-sesame-9", username: "bea1" });
    expect(ok.ok).toBe(true);
  });

  it("honors the internal passwordPreVerified flag to skip the hash check", async () => {
    const row = await usernameEscrowed("open-sesame-9");
    expect(await requestClaim(t.db, deps(), { platform: "telegram", accountId: pseudo, paymentId: row.id, to: DEST })).toEqual({
      ok: false,
      reason: "password_required",
    });
    const ok = await requestClaim(t.db, deps(), {
      platform: "telegram",
      accountId: pseudo,
      paymentId: row.id,
      to: DEST,
      passwordPreVerified: true,
    });
    expect(ok.ok).toBe(true);
  });

  it("never claims it as the real user ID, or lists it for anyone else", async () => {
    const row = await usernameEscrowed();
    expect(await requestClaim(t.db, deps(), { platform: "telegram", accountId: "5513112588", paymentId: row.id, to: DEST })).toEqual({ ok: false, reason: "not_found" });
    expect(await requestClaim(t.db, deps(), { platform: "x", accountId: pseudo, paymentId: row.id, to: DEST })).toEqual({ ok: false, reason: "not_found" });
    const ids = (await listClaimable(t.db, { platform: "telegram", accountId: pseudo }, NOW)).map((p) => p.id);
    expect(ids).toContain(row.id);
    expect((await listClaimable(t.db, { platform: "telegram", accountId: "5513112588" }, NOW)).map((p) => p.id)).not.toContain(row.id);
  });

  it("flags username-bound payments so linked-wallet claims never reach them", async () => {
    const row = await usernameEscrowed();
    expect(await isUsernameBoundPayment(t.db, row.id)).toBe(true);
    const salt = `0x${randomUUID().replaceAll("-", "").padEnd(64, "0")}` as Hex;
    const [normal] = await t.db
      .insert(payments)
      .values({
        id: randomUUID(),
        senderUserId: sender,
        idempotencyKey: randomUUID(),
        requestFingerprint: `h|${row.id}x`,
        recipientPlatform: "telegram",
        recipientAccountId: "5513112588",
        recipientHandle: "bea1",
        route: "escrow",
        status: "held",
        tokenAddress: USDC_ADDRESS.toLowerCase(),
        amountUnits: 25_000_000n,
        feeUnits: 200_000n,
        escrowSalt: salt,
        escrowRecipientKey: recipientKey("telegram", "5513112588", salt),
        escrowDepositId: BigInt(Math.floor(Math.random() * 1e9)),
        refundDays: 7,
        expiresAt: new Date(NOW.getTime() + 20 * 60 * 60 * 1000),
        claimTokenHash: null,
      })
      .returning();
    expect(await isUsernameBoundPayment(t.db, normal.id)).toBe(false);
    expect(await isUsernameBoundPayment(t.db, randomUUID())).toBe(false);
  });
});
