import { createHash, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { Address } from "viem";
import { approvalPasswords, dailySpend, identities, payments, users, wallets } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import { paymentSchema, type Payment } from "./api/contract";
import { storePassword } from "./approval-password";
import { recipientKey } from "./escrow";
import { DEFAULT_POLICY } from "./policy";
import {
  createPayment,
  lastDirectPayment,
  processPayment,
  sendLockKey,
  toPaymentResponse,
  visiblePayment,
  visiblePayments,
  type PaymentDeps,
  type PaymentRail,
} from "./payments";
import type { AccountLookup } from "./account-lookup";
import type { NetworkMode } from "./network-mode";
import type { Platform } from "./platforms";
import { telegramUsernameAccountId } from "./telegram";

const SITE = "http://localhost:3000";
const SECRET = "claim-link-secret-for-tests-0123456789";
const SMALL = 5_000_000n;
const PASSWORD = "test payment phrase";
const ESCROW = "0x00000000000000000000000000000000000E5c20";
const NOW = new Date("2026-10-10T06:00:00.000Z");

describeDb("payments", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    t = await freshDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });

  let n = 1000;
  /** A Fazer user with a wallet and optionally a linked X account. */
  async function account(opts: { xUserId?: string; wallet?: boolean } = {}) {
    const id = randomUUID();
    await t.db.insert(users).values({ id, name: "T", email: `${id}@example.com` });
    // Every payment authenticates, so senders carry a password to approve with.
    await storePassword(t.db, { userId: id, password: PASSWORD });
    const address = `0x${(n++).toString(16).padStart(40, "0")}`;
    const testnetAddress = `0x${(n++).toString(16).padStart(40, "0")}`;
    const circleWalletId = randomUUID();
    const testnetCircleWalletId = randomUUID();
    if (opts.wallet !== false) {
      await t.db.insert(wallets).values({ userId: id, circleWalletId, circleIdempotencyKey: randomUUID(), address });
      await t.db.insert(wallets).values({ userId: id, networkMode: "testnet", blockchain: "ARC-TESTNET", circleWalletId: testnetCircleWalletId, circleIdempotencyKey: randomUUID(), address: testnetAddress });
    }
    if (opts.xUserId) await t.db.insert(identities).values({ userId: id, platform: "x", accountId: opts.xUserId, username: `u${opts.xUserId}` });
    return { id, address, circleWalletId, testnet: { address: testnetAddress, circleWalletId: testnetCircleWalletId } };
  }

  const profile = (handle: string, userId: string): AccountLookup => ({
    ok: true,
    user: { handle, userId, name: handle, avatarUrl: null },
  });

  /** People by handle on X, and by "farcaster:<username>" on Farcaster. */
  function deps(over: Partial<PaymentDeps> & { people?: Record<string, AccountLookup>; balance?: bigint } = {}): PaymentDeps {
    const people = over.people ?? {};
    return {
      escrow: ESCROW,
      lookup: async (platform, handle) =>
        people[platform === "x" ? handle.toLowerCase() : `${platform}:${handle}`] ?? { ok: false, reason: "not_found" },
      balanceOf: async () => over.balance ?? 1_000_000_000n,
      site: SITE,
      claimSecret: SECRET,
      rp: { rpId: "localhost", origin: SITE },
      now: () => NOW,
      ...over,
    };
  }

  const send = (
    senderId: string,
    handle: string,
    totalUnits: bigint,
    over: { idempotencyKey?: string; passkeyAssertion?: string; password?: string; refundDays?: number; replyClaim?: boolean; platform?: Platform; networkMode?: NetworkMode } = {},
  ) => ({
    senderId,
    networkMode: over.networkMode,
    platform: over.platform ?? ("x" as const),
    handle,
    totalUnits,
    idempotencyKey: over.idempotencyKey ?? randomUUID(),
    refundDays: over.refundDays ?? 7,
    replyClaim: over.replyClaim ?? false,
    passkeyAssertion: over.passkeyAssertion,
    // Every send approves: the stored password by default, unless the test passes a passkey
    // assertion (or removes `password` from the spread) to exercise that path instead.
    password: over.password ?? (over.passkeyAssertion === undefined ? PASSWORD : undefined),
  });

  // --- routing ------------------------------------------------------------------------------------

  it("pays a recipient who is on Fazer directly, with 0% platform fee on Arc", async () => {
    const sender = await account();
    const recipient = await account({ xUserId: "7001" });
    const res = await createPayment(t.db, deps({ people: { jack: profile("jack", "7001") } }), send(sender.id, "jack", 10_000_000n, { networkMode: "testnet" }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.payment).toMatchObject({ route: "direct", status: "pending", recipientUserId: recipient.id, amountUnits: 10_000_000n, feeUnits: 0n });
    expect(res.payment.escrowSalt).toBeNull();
  });

  it("refuses escrow-only options for a linked recipient instead of diverting or ignoring them", async () => {
    const sender = await account();
    await account({ xUserId: "7091" });
    const people = { jack: profile("jack", "7091") };

    // A password would silently divert the direct delivery into a manual claim.
    const withPassword = await createPayment(t.db, deps({ people }), {
      ...send(sender.id, "jack", SMALL),
      claimPassword: "secret phrase",
    });
    expect(withPassword).toMatchObject({ ok: false, reason: "escrow_options_not_applicable" });

    // The private flag is meaningless on a wallet-to-wallet transfer.
    const withPrivate = await createPayment(t.db, deps({ people }), {
      ...send(sender.id, "jack", SMALL),
      isPrivate: true,
    });
    expect(withPrivate).toMatchObject({ ok: false, reason: "escrow_options_not_applicable" });

    // Claim by reply only exists for escrowed payments.
    const withReply = await createPayment(t.db, deps({ people }), send(sender.id, "jack", SMALL, { replyClaim: true }));
    expect(withReply).toMatchObject({ ok: false, reason: "escrow_options_not_applicable" });

    // An expiry can never apply to an irreversible direct transfer.
    const withExpiry = await createPayment(t.db, deps({ people }), send(sender.id, "jack", SMALL, { refundDays: 1 }));
    expect(withExpiry).toMatchObject({ ok: false, reason: "escrow_options_not_applicable" });

    // The same flags stay perfectly valid for a recipient who is not on Fazer.
    const unlinked = await createPayment(t.db, deps({ people: { newuser: profile("newuser", "7092") } }), {
      ...send(sender.id, "newuser", SMALL, { refundDays: 1 }),
      isPrivate: true,
    });
    expect(unlinked.ok).toBe(true);
    if (unlinked.ok) expect(unlinked.payment.route).toBe("escrow");
  });

  it("escrows for a recipient not on Fazer: fresh salt, matching recipient key, 7-day expiry, hashed claim link", async () => {
    const sender = await account();
    const res = await createPayment(t.db, deps({ people: { newuser: profile("newuser", "7002") } }), send(sender.id, "newuser", SMALL));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const p = res.payment;
    expect(p.route).toBe("escrow");
    expect(p.escrowRecipientKey).toBe(recipientKey("x", "7002", p.escrowSalt as `0x${string}`));
    expect(p.expiresAt?.toISOString()).toBe("2026-10-17T06:00:00.000Z");
    expect(p).toMatchObject({ refundDays: 7, replyClaim: false, escrowAddress: ESCROW.toLowerCase() });

    const body = toPaymentResponse(p, { viewerId: sender.id, site: SITE, claimSecret: SECRET });
    expect(paymentSchema.parse(body)).toBeTruthy();
    const token = (body as Extract<Payment, { route: "escrow" }>).claimUrl!.split("/claim/")[1];
    expect(p.claimTokenHash).toBe(createHash("sha256").update(token).digest("hex"));
  });

  it("pays a Farcaster username into escrow under its FID, with Farcaster's prefix on the key", async () => {
    const sender = await account();
    // Someone on Fazer has linked X with the same number: a Farcaster payment still never goes to them.
    await account({ xUserId: "7030" });
    const res = await createPayment(t.db, deps({ people: { "farcaster:alice": profile("alice", "7030") } }), send(sender.id, "alice", SMALL, { platform: "farcaster" }));
    if (!res.ok) throw new Error(res.reason);
    const p = res.payment;
    expect(p).toMatchObject({ route: "escrow", recipientPlatform: "farcaster", recipientAccountId: "7030", recipientHandle: "alice", recipientUserId: null });
    expect(p.escrowRecipientKey).toBe(recipientKey("farcaster", "7030", p.escrowSalt as `0x${string}`));
    expect(p.escrowRecipientKey).not.toBe(recipientKey("x", "7030", p.escrowSalt as `0x${string}`));
    const body = paymentSchema.parse(toPaymentResponse(p, { viewerId: sender.id, site: SITE, claimSecret: SECRET }));
    expect(body.counterparty).toEqual({ platform: "farcaster", handle: "alice", accountId: "7030" });
  });

  it("looks a Farcaster username up on Farcaster, not on X, and refuses claim by reply for it", async () => {
    const sender = await account();
    const asked: string[] = [];
    const d = deps({ lookup: async (platform, handle) => (asked.push(`${platform}:${handle}`), profile(handle, "7031")) });
    await createPayment(t.db, d, send(sender.id, "jack", SMALL, { platform: "farcaster" }));
    expect(asked).toEqual(["farcaster:jack"]);
    expect(await createPayment(t.db, d, send(sender.id, "jack", SMALL, { platform: "farcaster", replyClaim: true }))).toEqual({
      ok: false,
      reason: "reply_claim_on_x_only",
    });
  });

  it("treats the same handle on X and on Farcaster as different payments under one key", async () => {
    const sender = await account();
    const d = deps({ people: { jack: profile("jack", "7032"), "farcaster:jack": profile("jack", "7033") } });
    const idempotencyKey = randomUUID();
    const first = await createPayment(t.db, d, send(sender.id, "jack", SMALL, { idempotencyKey }));
    expect(first.ok).toBe(true);
    expect(await createPayment(t.db, d, send(sender.id, "jack", SMALL, { idempotencyKey, platform: "farcaster" }))).toEqual({
      ok: false,
      reason: "idempotency_conflict",
    });
  });

  it("keeps the refund time and claim by reply the sender chose for this payment", async () => {
    const sender = await account();
    const d = deps({ people: { newuser: profile("newuser", "7020") } });
    const res = await createPayment(t.db, d, send(sender.id, "newuser", SMALL, { refundDays: 1, replyClaim: true }));
    if (!res.ok) throw new Error(res.reason);
    expect(res.payment).toMatchObject({ refundDays: 1, replyClaim: true });
    expect(res.payment.expiresAt?.toISOString()).toBe("2026-10-11T06:00:00.000Z");
  });

  it("refuses a reused key that changes the refund time or claim by reply", async () => {
    const sender = await account();
    const d = deps({ people: { newuser: profile("newuser", "7021") } });
    const key = randomUUID();
    await createPayment(t.db, d, send(sender.id, "newuser", SMALL, { idempotencyKey: key }));
    expect(await createPayment(t.db, d, send(sender.id, "newuser", SMALL, { idempotencyKey: key, refundDays: 30 }))).toEqual({
      ok: false,
      reason: "idempotency_conflict",
    });
    expect(await createPayment(t.db, d, send(sender.id, "newuser", SMALL, { idempotencyKey: key, replyClaim: true }))).toEqual({
      ok: false,
      reason: "idempotency_conflict",
    });
  });

  it("uses a different salt for every deposit to the same person", async () => {
    const sender = await account();
    const d = deps({ people: { newuser: profile("newuser", "7003") } });
    const a = await createPayment(t.db, d, send(sender.id, "newuser", SMALL));
    const b = await createPayment(t.db, d, send(sender.id, "newuser", SMALL));
    expect(a.ok && b.ok && a.payment.escrowSalt !== b.payment.escrowSalt).toBe(true);
  });

  it("escrows when the recipient linked X but has no wallet yet", async () => {
    const sender = await account();
    await account({ xUserId: "7004", wallet: false });
    const res = await createPayment(t.db, deps({ people: { half: profile("half", "7004") } }), send(sender.id, "half", SMALL));
    expect(res.ok && res.payment.route).toBe("escrow");
  });

  // --- idempotency ---------------------------------------------------------------------------------

  it("returns the original payment, with the same claim link, when a request is retried", async () => {
    const sender = await account();
    const d = deps({ people: { newuser: profile("newuser", "7005") } });
    const key = randomUUID();
    const first = await createPayment(t.db, d, send(sender.id, "newuser", SMALL, { idempotencyKey: key }));
    const retry = await createPayment(t.db, d, send(sender.id, "NewUser", SMALL, { idempotencyKey: key }));
    expect(first.ok && retry.ok && retry.payment.id === first.payment.id).toBe(true);
    if (!first.ok || !retry.ok) return;
    const view = { viewerId: sender.id, site: SITE, claimSecret: SECRET };
    const escrowBody = (row: typeof retry.payment) => toPaymentResponse(row, view) as Extract<Payment, { route: "escrow" }>;
    expect(escrowBody(retry.payment).claimUrl).toBe(escrowBody(first.payment).claimUrl);
    expect(await t.db.select().from(payments).where(eq(payments.senderUserId, sender.id))).toHaveLength(1);
  });

  it("refuses a reused key with a different recipient or amount", async () => {
    const sender = await account();
    const d = deps({ people: { newuser: profile("newuser", "7006"), other: profile("other", "7007") } });
    const key = randomUUID();
    await createPayment(t.db, d, send(sender.id, "newuser", SMALL, { idempotencyKey: key }));
    expect(await createPayment(t.db, d, send(sender.id, "newuser", SMALL + 1n, { idempotencyKey: key }))).toEqual({ ok: false, reason: "idempotency_conflict" });
    expect(await createPayment(t.db, d, send(sender.id, "other", SMALL, { idempotencyKey: key }))).toEqual({ ok: false, reason: "idempotency_conflict" });
  });

  // --- multi-asset escrow sends (Base mainnet) ---------------------------------------------------------

  const V2 = "0xB345EEb622aD2295a6fC5622b482c6ac5d84455F" as Address;
  const NFLX = "0xb20000000000000000000058B8c947e44011dFE6" as Address;
  const ETH_ASSET = { symbol: "ETH", tokenAddress: "0x0000000000000000000000000000000000000000" as Address, decimals: 18 };
  const NFLX_ASSET = { symbol: "NFLX", tokenAddress: NFLX, decimals: 8 };
  const assetDeps = (people: Record<string, AccountLookup>) =>
    deps({ escrow: V2, people, balanceOfAsset: async () => 10n ** 22n, balance: 10n ** 22n });
  const withV2 = async (fn: () => Promise<void>) => {
    vi.stubEnv("ESCROW_V2_LIVE_ADDRESS", V2);
    try {
      await fn();
    } finally {
      vi.unstubAllEnvs();
    }
  };

  it("rejects asset sends off mainnet, on a legacy escrow, or with an unverifiable asset", async () => {
    const sender = await account();
    const people = { newuser: profile("newuser", "7008") };
    const envelope = 10_000_000n;
    // Testnet path is byte-identical: an asset send is refused outright.
    expect(
      await createPayment(t.db, assetDeps(people), { ...send(sender.id, "newuser", 1n), networkMode: "testnet", asset: NFLX_ASSET, spendEnvelopeUnits: envelope }),
    ).toEqual({ ok: false, reason: "asset_not_supported" });
    await withV2(async () => {
      // A legacy escrow address can never take a multi-asset deposit.
      const legacyDeps = deps({ escrow: ESCROW, people, balanceOfAsset: async () => 10n ** 22n });
      expect(
        await createPayment(t.db, legacyDeps, { ...send(sender.id, "newuser", 1n), networkMode: "mainnet", asset: NFLX_ASSET, spendEnvelopeUnits: envelope }),
      ).toEqual({ ok: false, reason: "asset_not_supported" });
      // A client-supplied address/decimals that disagrees with the seed fails closed.
      const wrong = { symbol: "NFLX", tokenAddress: `0x${"12".repeat(20)}` as Address, decimals: 8 };
      expect(
        await createPayment(t.db, assetDeps(people), { ...send(sender.id, "newuser", 1n), networkMode: "mainnet", asset: wrong, spendEnvelopeUnits: envelope }),
      ).toEqual({ ok: false, reason: "asset_not_supported" });
      // COIN has no deployed contract, so it is not sendable.
      const coin = { symbol: "COIN", tokenAddress: `0x${"34".repeat(20)}` as Address, decimals: 8 };
      expect(
        await createPayment(t.db, assetDeps(people), { ...send(sender.id, "newuser", 1n), networkMode: "mainnet", asset: coin, spendEnvelopeUnits: envelope }),
      ).toEqual({ ok: false, reason: "asset_not_supported" });
      // Missing the USDC spend envelope is a failure, not a silent bypass of the daily limit.
      expect(
        await createPayment(t.db, assetDeps(people), { ...send(sender.id, "newuser", 1n), networkMode: "mainnet", asset: NFLX_ASSET }),
      ).toEqual({ ok: false, reason: "asset_not_supported" });
    });
  });

  it("escrows a B20 stock on mainnet in its own base units and token columns", async () => {
    await withV2(async () => {
      const sender = await account();
      const res = await createPayment(t.db, assetDeps({ newuser: profile("newuser", "7009") }), {
        ...send(sender.id, "newuser", 123_456_789n),
        networkMode: "mainnet",
        asset: NFLX_ASSET,
        spendEnvelopeUnits: 13_000_000n,
      });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.payment).toMatchObject({
        route: "escrow",
        tokenSymbol: "NFLX",
        tokenDecimals: 8,
        tokenAddress: NFLX.toLowerCase(),
        escrowAddress: V2.toLowerCase(),
        amountUnits: 123_456_789n,
      });
    });
  });

  it("escrows native ETH with the zero token address, and rejects an asset-swapping replay", async () => {
    await withV2(async () => {
      const sender = await account();
      const people = { newuser: profile("newuser", "7010") };
      const key = randomUUID();
      const ethSend = { ...send(sender.id, "newuser", 500_000_000_000_000_000n, { idempotencyKey: key }), networkMode: "mainnet" as const, asset: ETH_ASSET, spendEnvelopeUnits: 100_000_000n };
      const first = await createPayment(t.db, assetDeps(people), ethSend);
      expect(first.ok).toBe(true);
      if (!first.ok) return;
      expect(first.payment).toMatchObject({ tokenSymbol: "ETH", tokenDecimals: 18, tokenAddress: ETH_ASSET.tokenAddress });
      // Same inputs replay idempotently...
      const again = await createPayment(t.db, assetDeps(people), ethSend);
      expect(again.ok).toBe(true);
      if (again.ok) expect(again.payment.id).toBe(first.payment.id);
      // ...but the same key under a different asset conflicts: the fingerprint binds the asset.
      expect(
        await createPayment(t.db, assetDeps(people), { ...ethSend, asset: NFLX_ASSET }),
      ).toEqual({ ok: false, reason: "idempotency_conflict" });
    });
  });

  it("counts a non-USDC escrow send by its USDC envelope, never its token units", async () => {
    await withV2(async () => {
      const sender = await account();
      const people = { newuser: profile("newuser", "7014") };
      // 0.5 ETH at a 100 USDC envelope. If the 24h sum counted token units, 5e17 wei would blow
      // the 500 USDC default limit and the USDC send below could never go through.
      const envelope = 100_000_000n;
      const eth = await createPayment(t.db, assetDeps(people), {
        ...send(sender.id, "newuser", 500_000_000_000_000_000n),
        networkMode: "mainnet",
        asset: ETH_ASSET,
        spendEnvelopeUnits: envelope,
      });
      expect(eth.ok).toBe(true);
      // The envelope was reserved into the daily ledger as USDC units.
      const [ledger] = await t.db
        .select()
        .from(dailySpend)
        .where(and(eq(dailySpend.userId, sender.id), eq(dailySpend.networkMode, "mainnet")));
      expect(ledger.spentUnits).toBe(envelope);
      // A following USDC send under the limit still succeeds: the payments-table 24h sum only
      // counts USDC rows, so the ETH row's wei units never entered it.
      const usdc = await createPayment(t.db, assetDeps(people), {
        ...send(sender.id, "newuser", 300_000_000n),
        networkMode: "mainnet",
      });
      expect(usdc.ok).toBe(true);
      // Envelope (100) + USDC row (300) leaves 100 of the 500 limit: another 200 must refuse.
      expect(
        await createPayment(t.db, assetDeps(people), { ...send(sender.id, "newuser", 200_000_000n), networkMode: "mainnet" }),
      ).toEqual({ ok: false, reason: "over_daily_limit" });
    });
  });

  // --- Phase 2 routing policy: direct-only secondaries, allowlist-gated escrow primaries ------------

  // RKTc: a live positive-supply SECONDARY stock (never default-enabled, never escrowed).
  const RKT = "0xb200000000000000000000000D3176ee4af1102d" as Address;
  const RKT_ASSET = { symbol: "RKT", tokenAddress: RKT, decimals: 8 };
  // TSLAc: a PRIMARY stock - escrow-eligible exactly when the onchain owner allowlist covers it.
  const TSLA = "0xb2000000000000000000001e800a7f5189430cD0" as Address;
  const TSLA_ASSET = { symbol: "TSLA", tokenAddress: TSLA, decimals: 8 };

  it("refuses a secondary stock for an unlinked handle with secondary_stock_direct_only, never consulting the allowlist", async () => {
    await withV2(async () => {
      const sender = await account();
      let allowlistConsulted = false;
      const d = deps({
        escrow: V2,
        people: { newuser: profile("newuser", "7101") },
        balanceOfAsset: async () => 10n ** 22n,
        balance: 10n ** 22n,
        escrowTokenAllowed: async () => {
          allowlistConsulted = true;
          return true;
        },
      });
      const res = await createPayment(t.db, d, {
        ...send(sender.id, "newuser", 100_000_000n),
        networkMode: "mainnet",
        asset: RKT_ASSET,
        spendEnvelopeUnits: 10_000_000n,
      });
      expect(res).toEqual({ ok: false, reason: "secondary_stock_direct_only" });
      // The rejection happens before any row exists - nothing may enter the escrow pipeline.
      expect(await t.db.select().from(payments).where(eq(payments.senderUserId, sender.id))).toHaveLength(0);
      expect(allowlistConsulted).toBe(false);
    });
  });

  it("pays a linked Fazer user a secondary stock directly, bypassing every escrow gate", async () => {
    await withV2(async () => {
      const sender = await account();
      const recipient = await account({ xUserId: "7102" });
      const d = deps({
        escrow: V2,
        people: { friend: profile("friend", "7102") },
        balanceOfAsset: async () => 10n ** 22n,
        balance: 10n ** 22n,
        // Direct deliveries never touch the escrow: if the allowlist is even consulted here, the
        // routing regressed back to escrow-coupled delivery.
        escrowTokenAllowed: async () => {
          throw new Error("allowlist must not be consulted for direct deliveries");
        },
      });
      const res = await createPayment(t.db, d, {
        ...send(sender.id, "friend", 123_456_789n),
        networkMode: "mainnet",
        asset: RKT_ASSET,
        spendEnvelopeUnits: 10_000_000n,
      });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.payment).toMatchObject({
        route: "direct",
        tokenSymbol: "RKT",
        tokenDecimals: 8,
        tokenAddress: RKT.toLowerCase(),
        amountUnits: 123_456_789n,
        recipientUserId: recipient.id,
      });
    });
  });

  it("refuses a primary stock escrow deposit the onchain allowlist does not cover", async () => {
    await withV2(async () => {
      const sender = await account();
      const d = deps({
        escrow: V2,
        people: { newuser: profile("newuser", "7103") },
        balanceOfAsset: async () => 10n ** 22n,
        balance: 10n ** 22n,
        // Simulates the 7 not-yet-allowlisted primaries (AMDc, ANTc, MSTRc, NOWc, ORCLc, PLTRc,
        // SNDKc): the deposit would revert TokenNotAllowed onchain, so it refuses here instead.
        escrowTokenAllowed: async () => false,
      });
      const res = await createPayment(t.db, d, {
        ...send(sender.id, "newuser", 100_000_000n),
        networkMode: "mainnet",
        asset: TSLA_ASSET,
        spendEnvelopeUnits: 10_000_000n,
      });
      expect(res).toEqual({ ok: false, reason: "escrow_token_not_allowed" });
      expect(await t.db.select().from(payments).where(eq(payments.senderUserId, sender.id))).toHaveLength(0);
    });
  });

  it("escrows a primary stock for an unlinked handle when the allowlist covers it", async () => {
    await withV2(async () => {
      const sender = await account();
      const d = deps({
        escrow: V2,
        people: { newuser: profile("newuser", "7104") },
        balanceOfAsset: async () => 10n ** 22n,
        balance: 10n ** 22n,
        escrowTokenAllowed: async () => true,
      });
      const res = await createPayment(t.db, d, {
        ...send(sender.id, "newuser", 50_000_000n),
        networkMode: "mainnet",
        asset: TSLA_ASSET,
        spendEnvelopeUnits: 10_000_000n,
      });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.payment).toMatchObject({
        route: "escrow",
        tokenSymbol: "TSLA",
        tokenDecimals: 8,
        tokenAddress: TSLA.toLowerCase(),
        escrowAddress: V2.toLowerCase(),
      });
    });
  });

  it("refuses a paused asset on every route with asset_transfer_paused", async () => {
    await withV2(async () => {
      const sender = await account();
      const recipient = await account({ xUserId: "7105" });
      const d = deps({
        escrow: V2,
        people: { friend: profile("friend", "7105") },
        balanceOfAsset: async () => 10n ** 22n,
        balance: 10n ** 22n,
        // The injected live feed reports a transfer pause - even a linked direct delivery stops.
        livePausedEntry: async () => ({ symbol: "TSLAc", pausedFeatures: [0] }),
      });
      const res = await createPayment(t.db, d, {
        ...send(sender.id, "friend", 100_000_000n),
        networkMode: "mainnet",
        asset: TSLA_ASSET,
        spendEnvelopeUnits: 10_000_000n,
      });
      expect(res).toEqual({ ok: false, reason: "asset_transfer_paused" });
      expect(await t.db.select().from(payments).where(eq(payments.senderUserId, sender.id))).toHaveLength(0);
    });
  });

  it("rejects escrow-only flags on a linked secondary-stock direct send", async () => {
    await withV2(async () => {
      const sender = await account();
      await account({ xUserId: "7106" });
      const d = deps({
        escrow: V2,
        people: { friend: profile("friend", "7106") },
        balanceOfAsset: async () => 10n ** 22n,
        balance: 10n ** 22n,
      });
      const res = await createPayment(t.db, d, {
        ...send(sender.id, "friend", 100_000_000n, { password: undefined }),
        networkMode: "mainnet",
        asset: RKT_ASSET,
        spendEnvelopeUnits: 10_000_000n,
        claimPassword: "a secret claim password",
      } as Parameters<typeof createPayment>[2]);
      expect(res).toEqual({ ok: false, reason: "escrow_options_not_applicable" });
    });
  });

  // --- refusals --------------------------------------------------------------------------------------

  it("refuses unknown handles and X outages without recording anything", async () => {
    const sender = await account();
    expect(await createPayment(t.db, deps(), send(sender.id, "nobody", SMALL))).toEqual({ ok: false, reason: "handle_not_found" });
    const down = deps({ lookup: async () => ({ ok: false, reason: "unavailable" }) });
    expect(await createPayment(t.db, down, send(sender.id, "jack", SMALL))).toEqual({ ok: false, reason: "lookup_unavailable" });
    expect(await t.db.select().from(payments).where(eq(payments.senderUserId, sender.id))).toHaveLength(0);
  });

  it("records a bigger payment the sender's password approves, and counts a wrong one", async () => {
    const sender = await account();
    await storePassword(t.db, { userId: sender.id, password: "a long enough phrase" });
    const d = deps({ people: { jack: profile("jack", "7099") } });
    const above = DEFAULT_POLICY.passkeyThreshold + 1n;
    expect(await createPayment(t.db, d, send(sender.id, "jack", above, { password: "a wrong phrase" }))).toEqual({
      ok: false,
      reason: "password_invalid",
      attemptsLeft: 4,
    });
    expect(await t.db.select().from(payments).where(eq(payments.senderUserId, sender.id))).toHaveLength(0);
    // The refused payment's transaction still keeps the wrong guess, and the right one clears it.
    const guesses = async () => (await t.db.select().from(approvalPasswords).where(eq(approvalPasswords.userId, sender.id)))[0].failedAttempts;
    expect(await guesses()).toBe(1);
    expect((await createPayment(t.db, d, send(sender.id, "jack", above, { password: "a long enough phrase" }))).ok).toBe(true);
    expect(await guesses()).toBe(0);
  });

  it("resolves the handle fresh at send time, never from the preview cache", async () => {
    const sender = await account();
    const calls: { fresh?: boolean }[] = [];
    const d = deps({ lookup: async (_platform, handle, opts) => (calls.push(opts ?? {}), profile(handle, "7008")) });
    await createPayment(t.db, d, send(sender.id, "jack", SMALL));
    expect(calls).toEqual([{ fresh: true }]);
  });

  it("refuses to pay your own X account", async () => {
    const sender = await account({ xUserId: "7009" });
    expect(await createPayment(t.db, deps({ people: { me: profile("me", "7009") } }), send(sender.id, "me", SMALL))).toEqual({
      ok: false,
      reason: "self_payment",
    });
  });

  it("refuses when the sender has no wallet", async () => {
    const sender = await account({ wallet: false });
    expect(await createPayment(t.db, deps({ people: { jack: profile("jack", "7010") } }), send(sender.id, "jack", SMALL))).toEqual({
      ok: false,
      reason: "no_wallet",
    });
  });

  it("refuses more than the on-chain balance, counting payments still in flight", async () => {
    const sender = await account();
    const d = deps({ people: { jack: profile("jack", "7011") }, balance: 8_000_000n });
    expect((await createPayment(t.db, d, send(sender.id, "jack", SMALL))).ok).toBe(true);
    // 8 USDC on-chain, 5 already pending: a second 5 USDC payment would overdraw.
    expect(await createPayment(t.db, d, send(sender.id, "jack", SMALL))).toEqual({ ok: false, reason: "insufficient_balance" });
  });

  it("enforces the daily limit over the last 24 hours, ignoring failed payments", async () => {
    const sender = await account();
    const d = deps({ people: { jack: profile("jack", "7012") }, balance: 10_000_000_000n });
    const per = 50_000_000n;
    let sent = 0n;
    while (sent + per <= DEFAULT_POLICY.dailyLimit) {
      expect((await createPayment(t.db, d, send(sender.id, "jack", per))).ok).toBe(true);
      sent += per;
    }
    const rest = DEFAULT_POLICY.dailyLimit - sent;
    if (rest > 0n) expect((await createPayment(t.db, d, send(sender.id, "jack", rest))).ok).toBe(true);
    expect(await createPayment(t.db, d, send(sender.id, "jack", 1n))).toEqual({ ok: false, reason: "over_daily_limit" });

    // A failed payment no longer counts, and payments older than 24 hours roll off.
    await t.db.update(payments).set({ status: "failed" }).where(eq(payments.senderUserId, sender.id));
    expect((await createPayment(t.db, d, send(sender.id, "jack", 1n))).ok).toBe(true);
  });

  it("asks for an approval on every payment before recording it, even 0.01 USDC", async () => {
    const sender = await account();
    const d = deps({ people: { jack: profile("jack", "7013") } });
    // No approval at all: even a fraction of a cent never records.
    expect(await createPayment(t.db, d, { ...send(sender.id, "jack", 10_000n), password: undefined })).toEqual({
      ok: false,
      reason: "approval_required",
    });
    // With the PIN/password approval the same tiny send goes through.
    expect((await createPayment(t.db, d, send(sender.id, "jack", 10_000n))).ok).toBe(true);
    const rows = await t.db.select().from(payments).where(eq(payments.senderUserId, sender.id));
    expect(rows).toHaveLength(1);
  });

  it("serialises a sender's sends: a send waits while another holds the sender's lock", async () => {
    const sender = await account();
    const d = deps({ people: { jack: profile("jack", "7014") } });
    const other = await t.pool.connect();
    try {
      await other.query("begin");
      await other.query("select pg_advisory_xact_lock(hashtext($1))", [sendLockKey(sender.id)]);

      let settled = false;
      const pending = createPayment(t.db, d, send(sender.id, "jack", SMALL)).then((r) => ((settled = true), r));
      await new Promise((r) => setTimeout(r, 300));
      expect(settled).toBe(false);

      await other.query("commit");
      expect((await pending).ok).toBe(true);
    } finally {
      other.release();
    }
  });

  it("lets only as many simultaneous sends through as the balance covers", async () => {
    const sender = await account();
    const d = deps({ people: { jack: profile("jack", "7019") }, balance: 8_000_000n });
    const results = await Promise.all(Array.from({ length: 4 }, () => createPayment(t.db, d, send(sender.id, "jack", SMALL))));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
  });

  // --- processing ------------------------------------------------------------------------------------

  function rail(fail = false) {
    const calls: { kind: "pay" | "deposit"; args: Record<string, unknown> }[] = [];
    const r: PaymentRail = {
      async pay(args) {
        calls.push({ kind: "pay", args });
        if (fail) throw new Error("Circle timed out");
        return "circle-tx-pay";
      },
      async deposit(args) {
        calls.push({ kind: "deposit", args });
        if (fail) throw new Error("Circle timed out");
        return "circle-tx-deposit";
      },
    };
    return { r, calls };
  }

  it("submits a direct payment through pay() with the fee, from the sender's Circle wallet to the recipient's address", async () => {
    const sender = await account();
    const recipient = await account({ xUserId: "7015" });
    const created = await createPayment(t.db, deps({ people: { jack: profile("jack", "7015") } }), send(sender.id, "jack", 10_000_000n));
    if (!created.ok) throw new Error(created.reason);
    const { r, calls } = rail();
    await processPayment(t.db, created.payment.id, r);

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      kind: "pay",
      args: { walletId: sender.circleWalletId, to: recipient.address, totalUnits: 10_000_000n, feeUnits: 5_000n },
    });
    const [row] = await t.db.select().from(payments).where(eq(payments.id, created.payment.id));
    expect(row.circleTxId).toBe("circle-tx-pay");
  });

  it("submits a secondary-stock direct payment through pay() with exact raw units and token", async () => {
    await withV2(async () => {
      const sender = await account();
      const recipient = await account({ xUserId: "7107" });
      const RKT_DIRECT = "0xb200000000000000000000000D3176ee4af1102d" as Address;
      const created = await createPayment(
        t.db,
        deps({
          escrow: V2,
          people: { friend: profile("friend", "7107") },
          balanceOfAsset: async () => 10n ** 22n,
          balance: 10n ** 22n,
          escrowTokenAllowed: async () => {
            throw new Error("allowlist must not be consulted for direct deliveries");
          },
        }),
        {
          ...send(sender.id, "friend", 123_456_789n),
          networkMode: "mainnet",
          asset: { symbol: "RKT", tokenAddress: RKT_DIRECT, decimals: 8 },
          spendEnvelopeUnits: 10_000_000n,
        },
      );
      if (!created.ok) throw new Error(created.reason);
      const { r, calls } = rail();
      await processPayment(t.db, created.payment.id, r);
      expect(calls).toHaveLength(1);
      // Raw ERC-20 units flow through untouched - no decimal round-trip anywhere.
      expect(calls[0]).toMatchObject({
        kind: "pay",
        args: {
          walletId: sender.circleWalletId,
          to: recipient.address,
          totalUnits: 123_456_789n,
          tokenAddress: RKT_DIRECT.toLowerCase(),
        },
      });
    });
  });

  it("submits an escrow payment through deposit() under its recipient key", async () => {
    const sender = await account();
    const created = await createPayment(t.db, deps({ people: { newuser: profile("newuser", "7016") } }), send(sender.id, "newuser", SMALL, { refundDays: 3, networkMode: "testnet" }));
    if (!created.ok) throw new Error(created.reason);
    const { r, calls } = rail();
    await processPayment(t.db, created.payment.id, r);
    expect(calls[0]).toMatchObject({
      kind: "deposit",
      args: {
        walletId: sender.testnet.circleWalletId,
        totalUnits: SMALL,
        feeUnits: 0n,
        recipient: created.payment.escrowRecipientKey,
        escrow: ESCROW.toLowerCase(),
        refundDelay: 3n * 24n * 60n * 60n,
      },
    });
  });

  it("never submits the same payment twice", async () => {
    const sender = await account();
    const created = await createPayment(t.db, deps({ people: { jack: profile("jack", "7017") } }), send(sender.id, "jack", SMALL));
    if (!created.ok) throw new Error(created.reason);
    const { r, calls } = rail();
    await Promise.all([processPayment(t.db, created.payment.id, r), processPayment(t.db, created.payment.id, r)]);
    await processPayment(t.db, created.payment.id, r);
    expect(calls).toHaveLength(1);
  });

  it("keeps a payment pending with the error when Circle fails, and retries with the same idempotency keys", async () => {
    const sender = await account();
    const created = await createPayment(t.db, deps({ people: { jack: profile("jack", "7018") } }), send(sender.id, "jack", SMALL));
    if (!created.ok) throw new Error(created.reason);

    const failing = rail(true);
    await processPayment(t.db, created.payment.id, failing.r);
    const [afterFail] = await t.db.select().from(payments).where(eq(payments.id, created.payment.id));
    expect(afterFail).toMatchObject({ status: "pending", circleTxId: null, failureReason: "Circle timed out" });

    const working = rail();
    await processPayment(t.db, created.payment.id, working.r);
    expect(working.calls[0].args.idempotencyKeys).toEqual(failing.calls[0].args.idempotencyKeys);
    const [afterRetry] = await t.db.select().from(payments).where(eq(payments.id, created.payment.id));
    expect(afterRetry).toMatchObject({ circleTxId: "circle-tx-deposit", failureReason: null }); // recipient not on Fazer: escrow
  });

  it("fails a payment on the first attempt when the submission error is permanent", async () => {
    const sender = await account();
    const created = await createPayment(t.db, deps({ people: { jack: profile("jack", "7021") } }), send(sender.id, "jack", SMALL));
    if (!created.ok) throw new Error(created.reason);

    const intentBindingError = new Error(
      "Intent binding unverified on Arc Testnet at 0x00000000000000000000000000000000000e5c20: depositIntentNonce does not exist on the deployment. The deployed contract predates intent-bound authorizations and must be redeployed from the current contracts before gasless execution can sign for it.",
    );
    intentBindingError.name = "IntentBindingUnverifiedError";
    const calls: unknown[] = [];
    const permanentRail: PaymentRail = {
      async pay() {
        throw intentBindingError;
      },
      async deposit(args) {
        calls.push(args);
        throw intentBindingError;
      },
    };
    await processPayment(t.db, created.payment.id, permanentRail);

    const [row] = await t.db.select().from(payments).where(eq(payments.id, created.payment.id));
    expect(row).toMatchObject({ status: "failed", circleTxId: null, submitAttempts: 1 });
    expect(row.failureReason).toContain("Intent binding unverified");

    // A permanent failure never retries: the payment is final, so later submissions are no-ops.
    await processPayment(t.db, created.payment.id, permanentRail);
    expect(calls).toHaveLength(1);
  });

  it("fails a payment on the first attempt when the sender has no wallet", async () => {
    const sender = await account();
    const created = await createPayment(t.db, deps({ people: { jack: profile("jack", "7022") } }), send(sender.id, "jack", SMALL, { networkMode: "testnet" }));
    if (!created.ok) throw new Error(created.reason);
    // A wallet deleted after recording can never reappear for this payment: permanent by construction.
    await t.db.delete(wallets).where(and(eq(wallets.userId, sender.id), eq(wallets.networkMode, "testnet")));

    const { r, calls } = rail();
    await processPayment(t.db, created.payment.id, r);

    expect(calls).toHaveLength(0);
    const [row] = await t.db.select().from(payments).where(eq(payments.id, created.payment.id));
    expect(row).toMatchObject({ status: "failed", circleTxId: null, submitAttempts: 1, failureReason: "Sender has no wallet" });
  });

  it("keeps retrying transient submission errors instead of failing fast", async () => {
    const sender = await account();
    const created = await createPayment(t.db, deps({ people: { jack: profile("jack", "7023") } }), send(sender.id, "jack", SMALL));
    if (!created.ok) throw new Error(created.reason);

    const failing = rail(true);
    await processPayment(t.db, created.payment.id, failing.r);
    const [row] = await t.db.select().from(payments).where(eq(payments.id, created.payment.id));
    expect(row).toMatchObject({ status: "pending", submitAttempts: 1, failureReason: "Circle timed out" });
  });

  it("shows a payment only to its sender, and lists theirs newest first", async () => {
    const sender = await account();
    const stranger = await account();
    const d = deps({ people: { jack: profile("jack", "7020") } });
    const a = await createPayment(t.db, d, send(sender.id, "jack", SMALL));
    const b = await createPayment(t.db, { ...d, now: () => new Date(NOW.getTime() + 1000) }, send(sender.id, "jack", SMALL));
    if (!a.ok || !b.ok) throw new Error("setup failed");

    expect((await visiblePayment(t.db, sender.id, a.payment.id))?.id).toBe(a.payment.id);
    expect(await visiblePayment(t.db, stranger.id, a.payment.id)).toBeNull();
    expect(await visiblePayment(t.db, sender.id, "not-a-uuid")).toBeNull();
    expect((await visiblePayments(t.db, sender.id)).map((p) => p.id)).toEqual([b.payment.id, a.payment.id]);
    expect(await visiblePayments(t.db, stranger.id)).toEqual([]);
  });

  it("shows a direct payment to its recipient as received, with the sender's X account when linked", async () => {
    const sender = await account({ xUserId: "7021" });
    const recipient = await account({ xUserId: "7022" });
    const stranger = await account();
    const created = await createPayment(t.db, deps({ people: { jack: profile("jack", "7022") } }), send(sender.id, "jack", SMALL));
    if (!created.ok) throw new Error(created.reason);

    const theirs = await visiblePayments(t.db, recipient.id);
    expect(theirs.map((p) => p.id)).toContain(created.payment.id);
    const row = await visiblePayment(t.db, recipient.id, created.payment.id);
    const body = toPaymentResponse(row!, { viewerId: recipient.id, site: SITE, claimSecret: SECRET });
    expect(paymentSchema.parse(body)).toMatchObject({ direction: "received", counterparty: { platform: "x", handle: "u7021", accountId: "7021" }, claimUrl: null });

    expect((await visiblePayment(t.db, recipient.id, created.payment.id))?.id).toBe(created.payment.id);
    expect(await visiblePayment(t.db, stranger.id, created.payment.id)).toBeNull();
    expect(await visiblePayments(t.db, stranger.id)).toEqual([]);
  });

  it("shows a received payment from a sender without X as from an unknown counterparty", async () => {
    const sender = await account();
    const recipient = await account({ xUserId: "7023" });
    const created = await createPayment(t.db, deps({ people: { jack: profile("jack", "7023") } }), send(sender.id, "jack", SMALL));
    if (!created.ok) throw new Error(created.reason);
    const row = await visiblePayment(t.db, recipient.id, created.payment.id);
    expect(paymentSchema.parse(toPaymentResponse(row!, { viewerId: recipient.id, site: SITE, claimSecret: SECRET })).counterparty).toBeNull();
  });

  // --- what the recipient sees ---------------------------------------------------------------------

  let depositId = 9_000n;
  /** An escrowed payment to an X account nobody linked, deposited on-chain. */
  async function heldFor(senderId: string, xUserId: string) {
    const created = await createPayment(t.db, deps({ people: { anon: profile("anon", xUserId) } }), send(senderId, "anon", SMALL, { networkMode: "testnet" }));
    if (!created.ok) throw new Error(created.reason);
    await t.db.update(payments).set({ status: "held", escrowDepositId: depositId++, txHash: `0x${"ab".repeat(32)}` }).where(eq(payments.id, created.payment.id));
    return created.payment.id;
  }

  it("shows a payment claimed into the user's wallet as received, once the claim has landed", async () => {
    const sender = await account({ xUserId: "7031" });
    const claimer = await account();
    const stranger = await account();
    const id = await heldFor(sender.id, "7032");

    // Signed and on its way: not theirs yet.
    await t.db.update(payments).set({ claimedTo: claimer.testnet.address }).where(eq(payments.id, id));
    expect((await visiblePayments(t.db, claimer.id, 50, "testnet")).map((p) => p.id)).not.toContain(id);
    expect(await visiblePayment(t.db, claimer.id, id, "testnet")).toBeNull();

    await t.db.update(payments).set({ status: "claimed" }).where(eq(payments.id, id));
    const [row] = (await visiblePayments(t.db, claimer.id, 50, "testnet")).filter((p) => p.id === id);
    expect(row?.claimedByViewer).toBe(true);
    const body = paymentSchema.parse(toPaymentResponse(row!, { viewerId: claimer.id, site: SITE, claimSecret: SECRET }));
    expect(body).toMatchObject({ direction: "received", route: "escrow", status: "claimed", amount: "5", fee: "0", claimUrl: null });
    expect(body.counterparty).toMatchObject({ platform: "x", handle: "u7031" });
    expect((await visiblePayment(t.db, claimer.id, id, "testnet"))?.claimedByViewer).toBe(true);

    // The sender still sees it as theirs, and nobody else sees it at all.
    expect(toPaymentResponse((await visiblePayment(t.db, sender.id, id, "testnet"))!, { viewerId: sender.id, site: SITE, claimSecret: SECRET }).direction).toBe("sent");
    expect(await visiblePayment(t.db, stranger.id, id, "testnet")).toBeNull();
    expect(() => toPaymentResponse({ ...row!, claimedByViewer: false }, { viewerId: stranger.id, site: SITE, claimSecret: SECRET })).toThrow();
  });

  it("never shows a claim to another address as the user's", async () => {
    const sender = await account();
    const user = await account();
    const id = await heldFor(sender.id, "7033");
    await t.db.update(payments).set({ status: "claimed", claimedTo: `0x${"cd".repeat(20)}` }).where(eq(payments.id, id));
    expect((await visiblePayments(t.db, user.id, 50, "testnet")).map((p) => p.id)).not.toContain(id);
    expect(await visiblePayment(t.db, user.id, id, "testnet")).toBeNull();
  });

  it("finds the newest direct payment that landed for a linked account", async () => {
    const sender = await account();
    const recipient = await account({ xUserId: "7034" });
    const people = { jack: profile("jack", "7034") };
    const first = await createPayment(t.db, deps({ people, now: () => new Date(NOW.getTime() - 60_000) }), send(sender.id, "jack", SMALL, { networkMode: "testnet" }));
    const second = await createPayment(t.db, deps({ people }), send(sender.id, "jack", 2n * SMALL, { networkMode: "testnet" }));
    if (!first.ok || !second.ok) throw new Error("not sent");
    const account7034 = { platform: "x" as const, accountId: "7034" };

    // Nothing has landed yet.
    expect(await lastDirectPayment(t.db, recipient.id, account7034, "testnet")).toBeNull();
    await t.db.update(payments).set({ status: "completed" }).where(eq(payments.id, first.payment.id));
    expect(await lastDirectPayment(t.db, recipient.id, account7034, "testnet")).toEqual({ amountUnits: SMALL, feeUnits: 0n, createdAt: new Date(NOW.getTime() - 60_000) });
    await t.db.update(payments).set({ status: "completed" }).where(eq(payments.id, second.payment.id));
    expect((await lastDirectPayment(t.db, recipient.id, account7034, "testnet"))?.amountUnits).toBe(2n * SMALL);

    // Only that account, and only its owner.
    expect(await lastDirectPayment(t.db, recipient.id, { platform: "farcaster", accountId: "7034" }, "testnet")).toBeNull();
    expect(await lastDirectPayment(t.db, sender.id, account7034, "testnet")).toBeNull();
  });
});

describeDb("username-bound Telegram payments", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    t = await freshDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });

  let n = 9000;
  async function account() {
    const id = randomUUID();
    await t.db.insert(users).values({ id, name: "T", email: `${id}@example.com` });
    await storePassword(t.db, { userId: id, password: PASSWORD });
    const address = `0x${(n++).toString(16).padStart(40, "0")}`;
    await t.db.insert(wallets).values({ userId: id, circleWalletId: randomUUID(), circleIdempotencyKey: randomUUID(), address });
    return { id, address };
  }

  const pseudo = (username: string) => telegramUsernameAccountId(username);
  const boundProfile = (username: string): AccountLookup => ({
    ok: true,
    user: { handle: username, userId: pseudo(username), name: `@${username}`, avatarUrl: null, unverifiedProfile: true, usernameBound: true },
  });
  /** As Case C, but forgetting the flag: the pseudo ID alone must enforce the same rules. */
  const boundProfileUnflagged = (username: string): AccountLookup => ({
    ok: true,
    user: { handle: username, userId: pseudo(username), name: `@${username}`, avatarUrl: null, unverifiedProfile: true },
  });

  function deps(people: Record<string, AccountLookup>) {
    return {
      escrow: ESCROW as `0x${string}`,
      lookup: async (_p: Platform, handle: string): Promise<AccountLookup> => people[handle] ?? { ok: false, reason: "not_found" },
      balanceOf: async () => 1_000_000_000n,
      site: SITE,
      claimSecret: SECRET,
      rp: { rpId: "localhost", origin: SITE },
      now: () => NOW,
    } as PaymentDeps;
  }

  const input = (senderId: string, handle: string, over: Record<string, unknown> = {}) => ({
    senderId,
    platform: "telegram" as const,
    handle,
    totalUnits: SMALL,
    idempotencyKey: randomUUID(),
    refundDays: 1,
    replyClaim: false,
    isPrivate: true,
    claimPassword: "correct-horse-battery",
    password: PASSWORD,
    ...over,
  });

  it("refuses a username-bound payment without the full protection rules", async () => {
    const sender = await account();
    const d = deps({ bea1: boundProfile("bea1") });
    for (const over of [
      { claimPassword: "" },
      { isPrivate: false },
      { refundDays: 2 },
      { replyClaim: true },
    ]) {
      const r = await createPayment(t.db, d, input(sender.id, "bea1", over));
      expect(r.ok).toBe(false);
      if (!r.ok && over.replyClaim !== true) expect(r.reason).toBe("username_payment_rules");
    }
    // An unflagged pseudo ID is just as strict.
    const d2 = deps({ bea1: boundProfileUnflagged("bea1") });
    const r = await createPayment(t.db, d2, input(sender.id, "bea1", { isPrivate: false }));
    expect(r).toMatchObject({ ok: false, reason: "username_payment_rules" });
  });

  it("refuses giving both the password and its hash", async () => {
    const sender = await account();
    const r = await createPayment(t.db, deps({ bea1: boundProfile("bea1") }), input(sender.id, "bea1", { claimPasswordHash: "scrypt$abc" }));
    expect(r).toMatchObject({ ok: false, reason: "claim_password_conflict" });
  });

  it("pays a linked Telegram user direct even when the sender typed their @username", async () => {
    const sender = await account();
    const recipient = await account();
    // The recipient linked Telegram under their real numeric ID, so squatting is impossible and
    // the anti-squatting rules have nothing to protect: the payment is a plain direct transfer.
    await t.db.insert(identities).values({ userId: recipient.id, platform: "telegram", accountId: "5513112588", username: "bea_linked" });
    const linked: AccountLookup = {
      ok: true,
      user: { handle: "bea_linked", userId: "5513112588", name: "@bea_linked", avatarUrl: null, usernameBound: true },
    };
    const r = await createPayment(t.db, deps({ bea_linked: linked }), input(sender.id, "bea_linked", { claimPassword: "", isPrivate: false, refundDays: 7 }));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.payment.route).toBe("direct");
  });

  it("escrows to the username's pseudo ID, private, 1-day refund, with a short code and password hash", async () => {
    const sender = await account();
    const r = await createPayment(t.db, deps({ bea1: boundProfile("bea1") }), input(sender.id, "bea1"));
    if (!r.ok) throw new Error("refused");
    expect(r.payment.route).toBe("escrow");
    expect(r.payment.recipientAccountId).toBe(pseudo("bea1"));
    expect(r.payment.recipientHandle).toBe("bea1");
    expect(r.payment.isPrivate).toBe(true);
    expect(r.payment.refundDays).toBe(1);
    expect(r.payment.claimCode).toMatch(/^[0-9]{7}$/);
    expect(r.payment.claimPasswordHash).toBeTruthy();
    expect(r.payment.escrowRecipientKey).toBe(recipientKey("telegram", pseudo("bea1"), r.payment.escrowSalt as `0x${string}`));
  });

  it("accepts an already-hashed claim password instead of plaintext", async () => {
    const sender = await account();
    const { hashPassword } = await import("better-auth/crypto");
    const hashed = await hashPassword("correct-horse-battery");
    const r = await createPayment(
      t.db,
      deps({ bea1: boundProfile("bea1") }),
      input(sender.id, "bea1", { claimPassword: "", claimPasswordHash: hashed }),
    );
    if (!r.ok) throw new Error("refused");
    expect(r.payment.claimPasswordHash).toBe(hashed);
  });
});
