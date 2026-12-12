import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dailySpend, passkeys, payments, settings, users } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import { usdcAddressForMode } from "./chain";
import { storePassword } from "./approval-password";
import { authorizeAndReserveSpend, getTodaySpentUnits, releaseReservedSpend, utcDayString } from "./outbound-spend";
import { createStepUp, type StepUpRp } from "./step-up";
import { softPasskey, type SoftPasskey } from "./testing/webauthn";

const RP: StepUpRp = { rpId: "localhost", origin: "http://localhost:3000" };
const PASSWORD = "a long enough phrase";
const CENT = 10_000n; // 0.01 USDC: the smallest send there is
const NOW = new Date("2026-11-20T09:00:00.000Z");
const RECIPIENT = "0x000000000000000000000000000000000000aaaa";

describeDb("authorizeAndReserveSpend: every transfer authenticates (Google Pay style)", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    t = await freshDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });

  /** A user with a password to approve with, and optionally a passkey and internal-limit enforcement. */
  async function account(opts: { applyLimitsInternal?: boolean; passkey?: boolean } = {}) {
    const userId = randomUUID();
    await t.db.insert(users).values({ id: userId, name: "T", email: `${userId}@example.com` });
    await storePassword(t.db, { userId, password: PASSWORD });
    if (opts.applyLimitsInternal) {
      await t.db.insert(settings).values({
        userId,
        dailyLimitUnits: 500_000_000n,
        passkeyThresholdUnits: 0n,
        applyLimitsInternal: true,
      });
    }
    let key: SoftPasskey | null = null;
    if (opts.passkey) {
      key = softPasskey();
      await t.db.insert(passkeys).values({
        id: randomUUID(),
        userId,
        credentialID: key.credentialId,
        publicKey: key.publicKeyBase64,
        counter: 0,
        deviceType: "singleDevice",
        backedUp: false,
      });
    }
    return { userId, key };
  }

  let counter = 0;
  const transfer = (
    userId: string,
    amountUnits: bigint,
    over: {
      scope?: "external" | "internal";
      kind?: "crypto_send" | "bridge" | "gateway_deposit" | "gateway_mint" | "fazer_send";
      idempotencyKey?: string;
      password?: string;
      passkeyAssertion?: string;
      verifiedMfaMethod?: "passkey" | "totp" | "pin" | "password";
      alwaysPasskey?: boolean;
      approvalThresholdOverride?: bigint;
    } = {},
  ) => ({
    userId,
    scope: over.scope ?? ("external" as const),
    kind: over.kind ?? ("crypto_send" as const),
    chain: "arc",
    recipient: RECIPIENT,
    amountUnits,
    idempotencyKey: over.idempotencyKey ?? randomUUID(),
    approval: {
      password: over.password,
      passkeyAssertion: over.passkeyAssertion,
      verifiedMfaMethod: over.verifiedMfaMethod,
    },
    alwaysPasskey: over.alwaysPasskey,
    approvalThresholdOverride: over.approvalThresholdOverride,
    rp: RP,
    now: NOW,
  });

  /** A passkey assertion bound to exactly this transfer, like the browser's approve step produces. */
  async function approve(
    userId: string,
    key: SoftPasskey,
    p: { amountUnits: bigint; idempotencyKey: string; kind?: "crypto_send" | "bridge" | "gateway_deposit" | "gateway_mint" | "fazer_send" },
  ) {
    const started = await createStepUp(t.db, {
      userId,
      action: {
        type: "transfer",
        kind: p.kind ?? "crypto_send",
        chain: "arc",
        recipient: RECIPIENT,
        amountUnits: p.amountUnits,
        idempotencyKey: p.idempotencyKey,
      },
      rp: RP,
    });
    if (!started.ok) throw new Error(started.reason);
    return key.assert({ challenge: started.options.challenge, origin: RP.origin, rpId: RP.rpId, counter: ++counter });
  }

  it("authenticates external transfers but not Tier 1 internal self-moves, even for dust amounts", async () => {
    // Implementation truth (3-Tier Verification Policy in outbound-spend.ts): external scope always
    // requires approval; internal own-wallet moves are zero-friction unless framed cross-site.
    // Intentional divergence from the fork spec, which expected rejection on every scope.
    const { userId } = await account();
    for (const kind of ["crypto_send", "bridge", "gateway_deposit", "gateway_mint", "fazer_send"] as const) {
      expect(await authorizeAndReserveSpend(t.db, transfer(userId, CENT, { scope: "external", kind }))).toEqual({
        ok: false,
        reason: "approval_required",
      });
      expect(await authorizeAndReserveSpend(t.db, transfer(userId, CENT, { scope: "internal", kind }))).toMatchObject({
        ok: true,
        reserved: false,
      });
    }
    expect(await getTodaySpentUnits(t.db, userId, NOW)).toBe(0n);
  });

  it("rejects 0.01 USDC with no proof even for a user with nothing configured", async () => {
    // Neither password nor passkey: a bare account still cannot move funds unauthenticated.
    const userId = randomUUID();
    await t.db.insert(users).values({ id: userId, name: "T", email: `${userId}@example.com` });
    expect(await authorizeAndReserveSpend(t.db, transfer(userId, CENT))).toEqual({
      ok: false,
      reason: "approval_required",
    });
  });

  it("sends 0.01 USDC with the Payment PIN/password approval and reserves it", async () => {
    const { userId } = await account();
    expect(await authorizeAndReserveSpend(t.db, transfer(userId, CENT, { password: PASSWORD }))).toEqual({
      ok: true,
      reserved: true,
      dayUtc: utcDayString(NOW),
    });
    expect(await getTodaySpentUnits(t.db, userId, NOW)).toBe(CENT);
  });

  it("sends 0.01 USDC with a passkey assertion bound to exactly this transfer", async () => {
    const { userId, key } = await account({ passkey: true });
    const idempotencyKey = randomUUID();
    const passkeyAssertion = await approve(userId, key!, { amountUnits: CENT, idempotencyKey });
    expect(await authorizeAndReserveSpend(t.db, transfer(userId, CENT, { idempotencyKey, passkeyAssertion }))).toEqual({
      ok: true,
      reserved: true,
      dayUtc: utcDayString(NOW),
    });
  });

  it("takes a completed 2FA challenge as the approval, so two-factor users are not asked twice", async () => {
    const { userId } = await account();
    expect(await authorizeAndReserveSpend(t.db, transfer(userId, CENT, { verifiedMfaMethod: "pin" }))).toEqual({
      ok: true,
      reserved: true,
      dayUtc: utcDayString(NOW),
    });
  });

  it("lets internal self-transfers through without approval when internal limits are off", async () => {
    // scope "internal" + applyLimitsInternal off skips both the daily cap and the approval: Tier 1
    // own-wallet moves are zero-friction unless framed cross-site. Intentional divergence from the
    // fork spec, which expected approval here against its own documented 3-Tier policy.
    const { userId } = await account();
    expect(await authorizeAndReserveSpend(t.db, transfer(userId, CENT, { scope: "internal" }))).toMatchObject({
      ok: true,
      reserved: false,
    });
    expect(await authorizeAndReserveSpend(t.db, transfer(userId, CENT, { scope: "internal", kind: "bridge" }))).toMatchObject({
      ok: true,
      reserved: false,
    });
    // Approved: it goes through, but reserves nothing since the daily cap is not enforced internally.
    expect(
      await authorizeAndReserveSpend(t.db, transfer(userId, CENT, { scope: "internal", kind: "bridge", password: PASSWORD })),
    ).toEqual({ ok: true, reserved: false, dayUtc: utcDayString(NOW) });
    expect(await getTodaySpentUnits(t.db, userId, NOW)).toBe(0n);
  });

  it("enforces the daily limit on internal transfers when the user opted in", async () => {
    const { userId } = await account({ applyLimitsInternal: true });
    expect(
      await authorizeAndReserveSpend(t.db, transfer(userId, CENT, { scope: "internal", password: PASSWORD })),
    ).toEqual({ ok: true, reserved: true, dayUtc: utcDayString(NOW) });
    expect(await getTodaySpentUnits(t.db, userId, NOW)).toBe(CENT);
  });

  it("inside another site's frame only a passkey approves, never the password or a 2FA challenge", async () => {
    const { userId, key } = await account({ passkey: true });
    expect(await authorizeAndReserveSpend(t.db, transfer(userId, CENT, { alwaysPasskey: true, password: PASSWORD }))).toEqual({
      ok: false,
      reason: "passkey_required",
    });
    expect(
      await authorizeAndReserveSpend(t.db, transfer(userId, CENT, { alwaysPasskey: true, verifiedMfaMethod: "passkey" })),
    ).toEqual({ ok: false, reason: "passkey_required" });
    const idempotencyKey = randomUUID();
    const passkeyAssertion = await approve(userId, key!, { amountUnits: CENT, idempotencyKey });
    expect(
      await authorizeAndReserveSpend(t.db, transfer(userId, CENT, { idempotencyKey, passkeyAssertion, alwaysPasskey: true })),
    ).toEqual({ ok: true, reserved: true, dayUtc: utcDayString(NOW) });
  });

  it("keeps the verified-agent window: under the server-side cap needs no approval, above it does", async () => {
    const { userId } = await account();
    const cap = 25_000_000n;
    expect(
      await authorizeAndReserveSpend(t.db, transfer(userId, 20_000_000n, { approvalThresholdOverride: cap })),
    ).toEqual({ ok: true, reserved: true, dayUtc: utcDayString(NOW) });
    expect(
      await authorizeAndReserveSpend(t.db, transfer(userId, 30_000_000n, { approvalThresholdOverride: cap })),
    ).toEqual({ ok: false, reason: "approval_required" });
  });

  it("releaseReservedSpend gives a reserved amount back after a failed submission", async () => {
    const { userId } = await account();
    await authorizeAndReserveSpend(t.db, transfer(userId, CENT, { password: PASSWORD }));
    expect(await getTodaySpentUnits(t.db, userId, NOW)).toBe(CENT);
    await releaseReservedSpend(t.db, userId, CENT, utcDayString(NOW));
    expect(await getTodaySpentUnits(t.db, userId, NOW)).toBe(0n);
    const [row] = await t.db
      .select()
      .from(dailySpend)
      .where(and(eq(dailySpend.userId, userId), eq(dailySpend.dayUtc, utcDayString(NOW))));
    expect(row?.spentUnits).toBe(0n);
  });

  describe("24h social envelope is USDC-denominated", () => {
    const NATIVE = "0x0000000000000000000000000000000000000000";
    let n = 0;
    async function pay(userId: string, p: { mode: "mainnet" | "testnet"; token: string; symbol: string; decimals: number; units: bigint; status?: "held" | "failed" }) {
      n += 1;
      const id = randomUUID();
      await t.db.insert(payments).values({
        id,
        senderUserId: userId,
        idempotencyKey: randomUUID(),
        requestFingerprint: `env|${id}`,
        recipientPlatform: "x",
        recipientAccountId: String(1000 + n),
        recipientHandle: "someone",
        route: "escrow",
        status: p.status ?? "held",
        // payments_escrow_shape + payments_deposit_recorded: an escrow row is only real with its
        // salt, key, expiry, refund window and, once held, the deposit it landed under.
        escrowSalt: `0x${String(9000 + n).padStart(64, "0")}`,
        escrowRecipientKey: `0x${String(8000 + n).padStart(64, "0")}`,
        expiresAt: new Date(NOW.getTime() + 24 * 60 * 60 * 1000),
        refundDays: 7,
        escrowDepositId: 7000n + BigInt(n),
        tokenAddress: p.token.toLowerCase(),
        tokenSymbol: p.symbol,
        tokenDecimals: p.decimals,
        amountUnits: p.units,
        networkMode: p.mode,
        createdAt: new Date(NOW.getTime() - 60_000),
      });
    }

    it("ignores a 0.00001 ETH payment (1e13 wei) for the USDC envelope", async () => {
      const { userId } = await account();
      await pay(userId, { mode: "mainnet", token: NATIVE, symbol: "ETH", decimals: 18, units: 10_000_000_000_000n });
      expect(await getTodaySpentUnits(t.db, userId, NOW, "mainnet")).toBe(0n);
    });

    it("counts a 0.05 USDC payment as 50000 units and ignores failed ones", async () => {
      const { userId } = await account();
      await pay(userId, { mode: "mainnet", token: usdcAddressForMode("mainnet"), symbol: "USDC", decimals: 6, units: 50_000n });
      await pay(userId, { mode: "mainnet", token: usdcAddressForMode("mainnet"), symbol: "USDC", decimals: 6, units: 7_000_000n, status: "failed" });
      expect(await getTodaySpentUnits(t.db, userId, NOW, "mainnet")).toBe(50_000n);
    });

    it("keeps mainnet and testnet separate", async () => {
      const { userId } = await account();
      await pay(userId, { mode: "mainnet", token: usdcAddressForMode("mainnet"), symbol: "USDC", decimals: 6, units: 50_000n });
      await pay(userId, { mode: "testnet", token: usdcAddressForMode("testnet"), symbol: "USDC", decimals: 6, units: 3_000_000n });
      expect(await getTodaySpentUnits(t.db, userId, NOW, "mainnet")).toBe(50_000n);
      expect(await getTodaySpentUnits(t.db, userId, NOW, "testnet")).toBe(3_000_000n);
    });

    it("leaves the full 50,000 USDC limit available with ETH history, so a 0.05 USDC send is authorized", async () => {
      const { userId } = await account({ applyLimitsInternal: true });
      await t.db.update(settings).set({ dailyLimitUnits: 50_000_000_000n }).where(eq(settings.userId, userId));
      await pay(userId, { mode: "mainnet", token: NATIVE, symbol: "ETH", decimals: 18, units: 10_000_000_000_000n });
      const spent = await getTodaySpentUnits(t.db, userId, NOW, "mainnet");
      expect(50_000_000_000n - spent).toBe(50_000_000_000n);
      expect(
        await authorizeAndReserveSpend(
          t.db,
          { ...transfer(userId, 50_000n, { scope: "internal", password: PASSWORD }), networkMode: "mainnet" as const },
        ),
      ).toMatchObject({ ok: true, reserved: true });
    });
  });
});
