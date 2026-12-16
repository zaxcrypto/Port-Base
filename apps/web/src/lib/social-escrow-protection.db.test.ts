import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { parseAbi, recoverAddress, recoverTypedDataAddress, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/db/client";
import { identities, payments, profiles, settings, users, wallets } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import { chainForMode, publicClient, USDC_ADDRESS } from "./chain";
import {
  claimLinkSummary,
  listClaimableEnriched,
  requestClaim,
  verifyClaimPassword,
  type ClaimDeps,
} from "./claims";
import { storePassword } from "./approval-password";
import { claimLinkSecret, escrowEnv } from "./env";
import { claimDomain, claimTypes } from "./escrow";
import { claimToken, createPayment, type PaymentDeps } from "./payments";
import { searchPublicProfiles, updateOwnProfile } from "./profiles";
import { syncRelays } from "./relay";
import { xBearerToken } from "./x";
import { lookupXUser } from "./x-users";

const ESCROW = "0x00000000000000000000000000000000000e5c20" as Address;
const RELAYER = "0x000000000000000000000000000000000000beef" as Address;
const DEST = "0x000000000000000000000000000000000000b0b0" as Address;
const SIGNER = privateKeyToAccount(`0x${"cd".repeat(32)}`);
const SECRET = "claim-link-secret-for-tests-0123456789abcdef";
const NOW = new Date("2026-11-18T08:00:00.000Z");
// Every payment a sender initiates authenticates, so test senders carry this password to approve with.
const SENDER_PW = "sender-approval-phrase";

describeDb("social escrow protection & cross-chain claims", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  let senderId: string;
  let linkedRecipientId: string;

  beforeAll(async () => {
    t = await freshDatabase();
    senderId = randomUUID();
    linkedRecipientId = randomUUID();
    await t.db.insert(users).values([
      { id: senderId, name: "Alice Sender", email: `${senderId}@example.com` },
      { id: linkedRecipientId, name: "Bob Linked", email: `${linkedRecipientId}@example.com` },
    ]);
    await t.db.insert(profiles).values({
      userId: senderId,
      username: "alicesender",
      displayName: "Alice Sender",
      avatarUrl: "/ai-avatars/nova-ai.svg",
    });
    await t.db.insert(wallets).values([
      {
        userId: senderId,
        circleWalletId: `cw_${senderId}`,
        circleIdempotencyKey: randomUUID(),
        address: "0x1111111111111111111111111111111111111111",
      },
      {
        userId: linkedRecipientId,
        circleWalletId: `cw_${linkedRecipientId}`,
        circleIdempotencyKey: randomUUID(),
        address: "0x2222222222222222222222222222222222222222",
      },
    ]);
    await t.db.insert(identities).values({
      userId: linkedRecipientId,
      platform: "x",
      accountId: "777888999",
      username: "bob_x",
      accountCreatedAt: new Date("2022-01-01T00:00:00.000Z"),
    });
    await t.db.insert(settings).values({
      userId: senderId,
      dailyLimitUnits: 1_000_000_000n,
      passkeyThresholdUnits: 1_000_000_000n,
    });
    await storePassword(t.db, { userId: senderId, password: SENDER_PW });
  });

  afterAll(async () => {
    await t?.drop();
  });

  // bob_x is linked to a Fazer wallet; unlinked_x is an X account nobody on Fazer owns, so it
  // is the one the escrow protection flows below can still exercise end to end.
  const UNLINKED_X_ID = "666555444";
  const paymentDeps = (): PaymentDeps => ({
    escrow: ESCROW,
    lookup: async (_platform, handle) => ({
      ok: true,
      user: {
        handle,
        userId: handle === "unlinked_x" ? UNLINKED_X_ID : "777888999",
        name: "Bob X",
        avatarUrl: null,
        accountCreatedAt: "2022-01-01T00:00:00.000Z",
      },
    }),
    balanceOf: async () => 500_000_000n,
    site: "https://fazer.test",
    claimSecret: SECRET,
    rp: { rpId: "fazer.test", origin: "https://fazer.test" },
    now: () => NOW,
  });

  const claimDeps = (): ClaimDeps => ({
    signer: SIGNER,
    escrow: ESCROW,
    now: () => NOW,
  });

  it("refuses escrow-only options for a linked recipient, and escrows protected payments to an unlinked one", async () => {
    // bob_x is linked on Fazer: a password, the private flag, claim by reply, or a non-default
    // expiry can never apply to a direct wallet transfer, so each is refused rather than
    // silently diverting the payment into a manual claim or dropping the option.
    const baseInput = {
      senderId,
      platform: "x" as const,
      handle: "bob_x",
      totalUnits: 10_000_000n,
      replyClaim: false,
      password: SENDER_PW,
    };
    for (const over of [
      { claimPassword: "CorrectPassword123", refundDays: 7 },
      { isPrivate: true, refundDays: 7 },
      { replyClaim: true, refundDays: 7 },
      { refundDays: 1 },
    ]) {
      const refused = await createPayment(t.db, paymentDeps(), { ...baseInput, idempotencyKey: randomUUID(), ...over });
      expect(refused).toMatchObject({ ok: false, reason: "escrow_options_not_applicable" });
    }

    // Without them the same payment is a plain direct transfer.
    const directRes = await createPayment(t.db, paymentDeps(), { ...baseInput, idempotencyKey: randomUUID(), refundDays: 7 });
    expect(directRes.ok).toBe(true);
    if (!directRes.ok) return;
    expect(directRes.payment.route).toBe("direct");

    // unlinked_x owns no Fazer account: protection still escrows there, exactly as before.
    const pubRes = await createPayment(t.db, paymentDeps(), {
      senderId,
      platform: "x",
      handle: "unlinked_x",
      totalUnits: 10_000_000n,
      idempotencyKey: randomUUID(),
      refundDays: 1,
      replyClaim: false,
      claimPassword: "CorrectPassword123",
      isPrivate: false,
      password: SENDER_PW,
    });
    expect(pubRes.ok).toBe(true);
    if (!pubRes.ok) return;
    expect(pubRes.payment.route).toBe("escrow");
    expect(pubRes.payment.claimPasswordHash).toBeTruthy();
    expect(pubRes.payment.claimPasswordHash).not.toBe("CorrectPassword123");
    expect(pubRes.payment.isPrivate).toBe(false);

    const privRes = await createPayment(t.db, paymentDeps(), {
      senderId,
      platform: "x",
      handle: "unlinked_x",
      totalUnits: 20_000_000n,
      idempotencyKey: randomUUID(),
      refundDays: 3,
      replyClaim: false,
      claimPassword: "PrivatePassword999",
      isPrivate: true,
      password: SENDER_PW,
    });
    expect(privRes.ok).toBe(true);
    if (!privRes.ok) return;
    expect(privRes.payment.route).toBe("escrow");
    expect(privRes.payment.isPrivate).toBe(true);

    // Simulate on-chain confirmation -> status = 'held' with txHash
    const fakeTxHash = `0x${"ab".repeat(32)}` as Hex;
    await t.db.update(payments).set({ status: "held", escrowDepositId: 101n, txHash: fakeTxHash }).where(eq(payments.id, pubRes.payment.id));
    await t.db.update(payments).set({ status: "held", escrowDepositId: 102n, txHash: fakeTxHash }).where(eq(payments.id, privRes.payment.id));

    // Public search (`includePrivate: false`) shows ONLY public payment, redacts txHash and sender.walletAddress
    const publicList = await listClaimableEnriched(t.db, { platform: "x", accountId: UNLINKED_X_ID }, { includePrivate: false, now: NOW });
    expect(publicList.map((p) => p.id)).toEqual([pubRes.payment.id]);
    expect(publicList[0]?.requiresPassword).toBe(true);
    expect(publicList[0]?.sender?.handle).toBe("alicesender");
    expect(publicList[0]?.txHash).toBeNull();
    expect(publicList[0]?.sender?.walletAddress).toBeNull();

    // Authenticated OAuth view (`includePrivate: true`) reveals BOTH public and private payments plus txHash & walletAddress
    const authList = await listClaimableEnriched(t.db, { platform: "x", accountId: UNLINKED_X_ID }, { includePrivate: true, now: NOW });
    expect(authList).toHaveLength(2);
    expect(authList[0]?.txHash).toBe(fakeTxHash);
    expect(authList[0]?.sender?.walletAddress).toBe("0x1111111111111111111111111111111111111111");

    // Claim link summary flags private payment for redaction
    const summary = await claimLinkSummary(t.db, claimToken(privRes.payment.id, SECRET));
    expect(summary?.isPrivate).toBe(true);
    expect(summary?.requiresPassword).toBe(true);

    // Missing or wrong password fails and 5 wrong tries lock the payment
    const missingPwd = await requestClaim(t.db, claimDeps(), {
      platform: "x",
      accountId: UNLINKED_X_ID,
      paymentId: privRes.payment.id,
      to: DEST,
    });
    expect(missingPwd).toEqual({ ok: false, reason: "password_required" });

    for (let i = 1; i <= 4; i++) {
      const bad = await verifyClaimPassword(t.db, {
        platform: "x",
        accountId: UNLINKED_X_ID,
        paymentId: privRes.payment.id,
        password: `wrong_${i}`,
        now: NOW,
      });
      expect(bad).toEqual({ ok: false, reason: "password_invalid", attemptsLeft: 5 - i });
    }
    const fifth = await verifyClaimPassword(t.db, {
      platform: "x",
      accountId: UNLINKED_X_ID,
      paymentId: privRes.payment.id,
      password: "wrong_5",
      now: NOW,
    });
    expect(fifth.ok).toBe(false);
    if (!fifth.ok) expect(fifth.reason).toBe("password_locked");

    // Public payment unlocks with correct password and signs cross-chain claim to Solana via relayer
    const okVerify = await verifyClaimPassword(t.db, {
      platform: "x",
      accountId: UNLINKED_X_ID,
      paymentId: pubRes.payment.id,
      password: "CorrectPassword123",
      now: NOW,
    });
    expect(okVerify).toEqual({ ok: true, expiresInSeconds: 120 });

    const solDest = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
    const claimed = await requestClaim(t.db, claimDeps(), {
      platform: "x",
      accountId: UNLINKED_X_ID,
      paymentId: pubRes.payment.id,
      to: RELAYER,
      password: "CorrectPassword123",
      chain: "solana",
      externalAddress: solDest,
    });
    expect(claimed.ok).toBe(true);
    if (!claimed.ok) return;
    expect(claimed.claim.chain).toBe("solana");
    expect(claimed.claim.externalAddress).toBe(solDest);

    const recovered = await recoverTypedDataAddress({
      domain: claimDomain(ESCROW, chainForMode(pubRes.payment.networkMode).id),
      types: claimTypes,
      primaryType: "Claim",
      message: {
        depositId: claimed.claim.depositId,
        recipient: claimed.claim.recipient,
        to: claimed.claim.to,
        deadline: claimed.claim.deadline,
      },
      signature: claimed.claim.signature,
    });
    expect(recovered.toLowerCase()).toBe(SIGNER.address.toLowerCase());
  });

  it("enforces profile handle immutability, wildcard search escaping, PII redaction, failed-claim cleanup, and DB check constraints", async () => {
    // 1. Handle immutability + search wildcard escaping
    const imm = await updateOwnProfile(t.db, { userId: senderId, username: "alice_new", displayName: "Alice Renamed" });
    expect(imm).toEqual({ ok: false, reason: "immutable", message: "Your Fazer ID (@username) is permanent and cannot be changed" });

    const okDisplay = await updateOwnProfile(t.db, { userId: senderId, displayName: "Alice Display Updated" });
    expect(okDisplay.ok).toBe(true);
    if (okDisplay.ok) {
      expect(okDisplay.profile.username).toBe("alicesender");
      expect(okDisplay.profile.displayName).toBe("Alice Display Updated");
    }

    expect(await searchPublicProfiles(t.db, { query: "", excludeUserId: linkedRecipientId })).toEqual([]);
    expect(await searchPublicProfiles(t.db, { query: "%", excludeUserId: linkedRecipientId })).toEqual([]);
    expect(await searchPublicProfiles(t.db, { query: "alice_display", excludeUserId: linkedRecipientId })).toEqual([]);
    const realSearch = await searchPublicProfiles(t.db, { query: "alicesender", excludeUserId: linkedRecipientId });
    expect(realSearch.map((u) => u.username)).toEqual(["alicesender"]);

    // 2. Sender without Fazer profile never leaks private users.name or users.image
    const noProfUserId = randomUUID();
    await t.db.insert(users).values({
      id: noProfUserId,
      name: "Secret Private Google Name",
      email: `${noProfUserId}@example.com`,
      image: "https://private.example/secret-avatar.jpg",
    });
    await t.db.insert(wallets).values({
      userId: noProfUserId,
      circleWalletId: `cw_${noProfUserId}`,
      circleIdempotencyKey: randomUUID(),
      address: "0x3333333333333333333333333333333333333333",
    });
    await storePassword(t.db, { userId: noProfUserId, password: SENDER_PW });
    const noProfPay = await createPayment(t.db, paymentDeps(), {
      senderId: noProfUserId,
      platform: "x",
      handle: "unlinked_x",
      totalUnits: 5_000_000n,
      idempotencyKey: randomUUID(),
      refundDays: 1,
      replyClaim: false,
      password: SENDER_PW,
    });
    expect(noProfPay.ok).toBe(true);
    if (noProfPay.ok) {
      await t.db
        .update(payments)
        .set({
          status: "held",
          escrowDepositId: 201n,
          route: "escrow",
          escrowSalt: `0x${"11".repeat(32)}`,
          escrowRecipientKey: `0x${"22".repeat(32)}`,
          refundDays: 1,
          expiresAt: new Date(NOW.getTime() + 86_400_000),
        })
        .where(eq(payments.id, noProfPay.payment.id));
    }
    const listNoProf = await listClaimableEnriched(t.db, { platform: "x", accountId: UNLINKED_X_ID }, { includePrivate: false, now: NOW });
    const entry = noProfPay.ok ? listNoProf.find((x) => x.id === noProfPay.payment.id) : undefined;
    // Recipient linkedRecipientId has no direct escrow unless password/private or forced, let's check via noProfPriv below
    void entry;

    const noProfPriv = await createPayment(t.db, paymentDeps(), {
      senderId: noProfUserId,
      platform: "x",
      handle: "unlinked_x",
      totalUnits: 5_000_000n,
      idempotencyKey: randomUUID(),
      refundDays: 1,
      replyClaim: false,
      claimPassword: "Password1234",
      isPrivate: false,
      password: SENDER_PW,
    });
    expect(noProfPriv.ok).toBe(true);
    if (!noProfPriv.ok) return;
    await t.db.update(payments).set({ status: "held", escrowDepositId: 202n }).where(eq(payments.id, noProfPriv.payment.id));
    const listPub = await listClaimableEnriched(t.db, { platform: "x", accountId: UNLINKED_X_ID }, { includePrivate: false, now: NOW });
    const leaked = listPub.find((x) => x.id === noProfPriv.payment.id);
    expect(leaked?.sender?.handle).toBe("fazer");
    expect(leaked?.sender?.displayName).toBe("Fazer User");
    expect(leaked?.sender?.avatarUrl).toBeNull();
    expect(leaked?.sender?.walletAddress).toBeNull();

    // 3. Failed syncRelays clears claimChain & claimExternalAddress cleanly
    const failedClaimRes = await requestClaim(t.db, claimDeps(), {
      platform: "x",
      accountId: UNLINKED_X_ID,
      paymentId: noProfPriv.payment.id,
      to: RELAYER,
      password: "Password1234",
      chain: "base",
      externalAddress: DEST,
    });
    expect(failedClaimRes.ok).toBe(true);
    await t.db
      .update(payments)
      .set({ claimCircleTxId: "failed-circle-relay-id" })
      .where(eq(payments.id, noProfPriv.payment.id));
    await syncRelays(
      t.db,
      {
        escrow: ESCROW,
        circleTx: async () => ({ state: "FAILED", errorReason: "simulated failure" }),
        receipt: async () => null,
        blockTime: async () => NOW,
      },
      "mainnet",
    );
    const [afterReset] = await t.db.select().from(payments).where(eq(payments.id, noProfPriv.payment.id));
    expect(afterReset.claimSignature).toBeNull();
    expect(afterReset.claimedTo).toBeNull();
    expect(afterReset.claimChain).toBeNull();
    expect(afterReset.claimExternalAddress).toBeNull();

    // 4. DB check constraints reject invalid claimChain or cross-chain shape
    await expect(
      t.db.insert(payments).values({
        senderUserId: senderId,
        idempotencyKey: randomUUID(),
        requestFingerprint: `bad-chain|${randomUUID()}`,
        recipientPlatform: "x",
        recipientAccountId: "777888999",
        recipientHandle: "bob_x",
        route: "escrow",
        status: "held",
        tokenAddress: USDC_ADDRESS.toLowerCase(),
        amountUnits: 1_000_000n,
        feeUnits: 0n,
        escrowSalt: `0x${"11".repeat(32)}`,
        escrowRecipientKey: `0x${"22".repeat(32)}`,
        escrowDepositId: 9001n,
        refundDays: 1,
        expiresAt: new Date(NOW.getTime() + 86_400_000),
        claimChain: "ethereum_invalid",
        claimExternalAddress: DEST,
      }),
    ).rejects.toThrow();

    await expect(
      t.db.insert(payments).values({
        senderUserId: senderId,
        idempotencyKey: randomUUID(),
        requestFingerprint: `bad-shape|${randomUUID()}`,
        recipientPlatform: "x",
        recipientAccountId: "777888999",
        recipientHandle: "bob_x",
        route: "escrow",
        status: "held",
        tokenAddress: USDC_ADDRESS.toLowerCase(),
        amountUnits: 1_000_000n,
        feeUnits: 0n,
        escrowSalt: `0x${"11".repeat(32)}`,
        escrowRecipientKey: `0x${"22".repeat(32)}`,
        escrowDepositId: 9002n,
        refundDays: 1,
        expiresAt: new Date(NOW.getTime() + 86_400_000),
        claimChain: "base",
        claimExternalAddress: null,
      }),
    ).rejects.toThrow();
  });
});

describe.runIf(process.env.RUN_LIVE_E2E === "1")("live E2E backend verification (Postgres + X API + Arc Escrow)", () => {
  const senderId = `live_e2e_sender_${randomUUID()}`;
  const linkedId = `live_e2e_linked_${randomUUID()}`;
  const syntheticXId = `888${Math.floor(1_000_000_000 + Math.random() * 8_999_999_999)}`;
  const createdPaymentIds: string[] = [];

  afterAll(async () => {
    const database = db();
    if (createdPaymentIds.length > 0) {
      await database.delete(payments).where(inArray(payments.id, createdPaymentIds)).catch(() => {});
    }
    await database.delete(identities).where(eq(identities.userId, linkedId)).catch(() => {});
    await database.delete(settings).where(eq(settings.userId, senderId)).catch(() => {});
    await database.delete(wallets).where(inArray(wallets.userId, [senderId, linkedId])).catch(() => {});
    await database.delete(profiles).where(eq(profiles.userId, senderId)).catch(() => {});
    await database.delete(users).where(inArray(users.id, [senderId, linkedId])).catch(() => {});
  });

  it("executes createPayment -> public/private search -> scrypt 5-try lockout -> live Arc DotsPayEscrow EIP-712 claim", async () => {
    // 1. Live X API lookup check
    const liveX = await lookupXUser("jack", xBearerToken());
    expect(liveX.ok).toBe(true);
    if (liveX.ok) expect(liveX.user.userId).toBe("12");

    const database = db();
    const ee = escrowEnv();
    const realEscrow = ee.ESCROW_ADDRESS as Address;
    const realSigner = privateKeyToAccount(ee.CLAIM_SIGNER_PRIVATE_KEY as `0x${string}`);
    const secret = claimLinkSecret();

    // 2. Seed isolated sender (with a password: every payment approves now) & linked recipient
    const uname = `e2e${randomUUID().replaceAll("-", "").slice(0, 10)}`;
    await database.insert(users).values([
      { id: senderId, name: "Live E2E Sender", email: `${senderId}@fazer.local`, emailVerified: true },
      { id: linkedId, name: "Live Linked User", email: `${linkedId}@fazer.local`, emailVerified: true },
    ]);
    await database.insert(profiles).values({
      userId: senderId,
      username: uname,
      displayName: "Live E2E Sender",
      avatarUrl: "/ai-avatars/pixel-bot.svg",
    });
    await database.insert(settings).values({
      userId: senderId,
      dailyLimitUnits: 1_000_000_000n,
      passkeyThresholdUnits: 1_000_000_000n,
    });
    await storePassword(database, { userId: senderId, password: SENDER_PW });
    await database.insert(wallets).values([
      {
        userId: senderId,
        circleWalletId: `live_cw_${senderId}`,
        circleIdempotencyKey: randomUUID(),
        address: `0x${randomUUID().replaceAll("-", "").padEnd(40, "a").slice(0, 40)}`,
      },
      {
        userId: linkedId,
        circleWalletId: `live_cw_${linkedId}`,
        circleIdempotencyKey: randomUUID(),
        address: `0x${randomUUID().replaceAll("-", "").padEnd(40, "b").slice(0, 40)}`,
      },
    ]);

    const pDeps: PaymentDeps = {
      escrow: realEscrow,
      lookup: async (_p, h) => ({
        ok: true,
        user: {
          handle: h,
          userId: syntheticXId,
          name: "Synthetic Target",
          avatarUrl: null,
          accountCreatedAt: "2020-05-01T00:00:00.000Z",
        },
      }),
      balanceOf: async () => 500_000_000n,
      site: "http://localhost:3000",
      claimSecret: secret,
      rp: { rpId: "localhost", origin: "http://localhost:3000" },
    };

    // 3. Create Public Password payment & Private Password payment via real createPayment()
    const pub = await createPayment(database, pDeps, {
      senderId,
      platform: "x",
      handle: "synthetic_x_target",
      totalUnits: 12_000_000n,
      idempotencyKey: randomUUID(),
      refundDays: 1,
      replyClaim: false,
      claimPassword: "TestnetPassword123!",
      isPrivate: false,
      password: SENDER_PW,
    });
    expect(pub.ok).toBe(true);
    if (!pub.ok) return;
    createdPaymentIds.push(pub.payment.id);
    expect(pub.payment.route).toBe("escrow");

    const priv = await createPayment(database, pDeps, {
      senderId,
      platform: "x",
      handle: "synthetic_x_target",
      totalUnits: 30_000_000n,
      idempotencyKey: randomUUID(),
      refundDays: 3,
      replyClaim: false,
      claimPassword: "HiddenPrivatePassword!",
      isPrivate: true,
      password: SENDER_PW,
    });
    expect(priv.ok).toBe(true);
    if (!priv.ok) return;
    createdPaymentIds.push(priv.payment.id);
    expect(priv.payment.route).toBe("escrow");
    expect(priv.payment.isPrivate).toBe(true);

    const fakeDepositTx = `0x${"ef".repeat(32)}` as Hex;
    await database.update(payments).set({ status: "held", escrowDepositId: 990001n, txHash: fakeDepositTx }).where(eq(payments.id, pub.payment.id));
    await database.update(payments).set({ status: "held", escrowDepositId: 990002n, txHash: fakeDepositTx }).where(eq(payments.id, priv.payment.id));

    // 4. Verify public search hides private payment AND redacts txHash + walletAddress; OAuth search reveals both + metadata
    const publicSearch = await listClaimableEnriched(database, { platform: "x", accountId: syntheticXId }, { includePrivate: false });
    expect(publicSearch.map((p) => p.id)).toEqual([pub.payment.id]);
    expect(publicSearch[0]?.sender?.handle).toBe(uname);
    expect(publicSearch[0]?.requiresPassword).toBe(true);
    expect(publicSearch[0]?.txHash).toBeNull();
    expect(publicSearch[0]?.sender?.walletAddress).toBeNull();

    const oauthSearch = await listClaimableEnriched(database, { platform: "x", accountId: syntheticXId }, { includePrivate: true });
    expect(oauthSearch).toHaveLength(2);
    expect(oauthSearch[0]?.txHash).toBe(fakeDepositTx);

    const privSummary = await claimLinkSummary(database, claimToken(priv.payment.id, secret));
    expect(privSummary?.isPrivate).toBe(true);

    // 4b. Verify handle immutability, wildcard escaping, and 0028 DB constraints against live Postgres
    const imm = await updateOwnProfile(database, { userId: senderId, username: `${uname}x` });
    expect(imm).toEqual({ ok: false, reason: "immutable", message: "Your Fazer ID (@username) is permanent and cannot be changed" });
    expect(await searchPublicProfiles(database, { query: "", excludeUserId: linkedId })).toEqual([]);
    expect(await searchPublicProfiles(database, { query: "%", excludeUserId: linkedId })).toEqual([]);
    const found = await searchPublicProfiles(database, { query: uname, excludeUserId: linkedId });
    expect(found.map((u) => u.username)).toEqual([uname]);

    // 5. Verify 5-attempt lockout on priv payment
    for (let i = 1; i <= 5; i++) {
      const r = await verifyClaimPassword(database, {
        platform: "x",
        accountId: syntheticXId,
        paymentId: priv.payment.id,
        password: `bad_${i}`,
      });
      if (i < 5) expect(r).toEqual({ ok: false, reason: "password_invalid", attemptsLeft: 5 - i });
      else expect(r.ok === false && r.reason === "password_locked").toBe(true);
    }

    // 6. Claim pub payment to Base Sepolia external wallet via requestClaim() & verify EIP-712 against live Arc RPC!
    const relayerArc = "0x17eda741b9df81286378a7d9464153b8548eca8d" as Address;
    const baseExt = "0xd448777940dFaBF65FD259fA8a9903e60E1FF178";
    const claimRes = await requestClaim(
      database,
      { signer: realSigner, escrow: realEscrow },
      {
        platform: "x",
        accountId: syntheticXId,
        paymentId: pub.payment.id,
        to: relayerArc,
        password: "TestnetPassword123!",
        chain: "base",
        externalAddress: baseExt,
        accountCreatedAt: new Date("2020-05-01T00:00:00.000Z"),
      },
    );
    expect(claimRes.ok).toBe(true);
    if (!claimRes.ok) return;
    expect(claimRes.claim.chain).toBe("base");
    expect(claimRes.claim.externalAddress).toBe(baseExt);

    const arcClient = publicClient(process.env.ARC_RPC_URL);
    const abi = parseAbi([
      "function claimSigner() view returns (address)",
      "function claimDigest(uint256 depositId, bytes32 recipient, address to, uint256 deadline) view returns (bytes32)",
    ]);
    const [digest, onchainSigner] = await Promise.all([
      arcClient.readContract({
        address: realEscrow,
        abi,
        functionName: "claimDigest",
        args: [claimRes.claim.depositId, claimRes.claim.recipient, claimRes.claim.to, claimRes.claim.deadline],
      }),
      arcClient.readContract({ address: realEscrow, abi, functionName: "claimSigner" }),
    ]);
    const recovered = await recoverAddress({ hash: digest, signature: claimRes.claim.signature });
    expect(recovered.toLowerCase()).toBe(onchainSigner.toLowerCase());

    // 7. Verify 0028 DB check constraint rejects invalid claimChain on live Postgres
    await expect(
      database.insert(payments).values({
        senderUserId: senderId,
        idempotencyKey: randomUUID(),
        requestFingerprint: `bad-live-chain|${randomUUID()}`,
        recipientPlatform: "x",
        recipientAccountId: syntheticXId,
        recipientHandle: "synthetic_x_target",
        route: "escrow",
        status: "held",
        tokenAddress: USDC_ADDRESS.toLowerCase(),
        amountUnits: 1_000_000n,
        feeUnits: 0n,
        escrowSalt: `0x${"33".repeat(32)}`,
        escrowRecipientKey: `0x${"44".repeat(32)}`,
        escrowDepositId: 990999n,
        refundDays: 1,
        expiresAt: new Date(Date.now() + 86_400_000),
        claimChain: "base",
        claimExternalAddress: null,
      }),
    ).rejects.toThrow();
  }, 30_000);
});
