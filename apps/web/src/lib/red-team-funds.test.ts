import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import { encodePacked, keccak256, type Hex } from "viem";

/**
 * RED TEAM SUBAGENT 1 - fund drain, double spend, step-up bypass and economic exploits.
 * These tests are permanent regression locks. Each vector was first attempted against the
 * pre-fix implementation; verdicts and exact evidence are recorded in docs/red-team/funds.md.
 */

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

// -----------------------------------------------------------------------------
// Route-handler mocks for /api/verify/intents/[intentId]/execute
// -----------------------------------------------------------------------------

const verifyPinMock = vi.fn();
const verifyPasskeyMock = vi.fn();
const getIntentMock = vi.fn();
const claimIntentMock = vi.fn();
const createPaymentMock = vi.fn();
const evaluateQuoteMock = vi.fn();
const refreshSettlementMock = vi.fn();
const markIntentFailedMock = vi.fn();
const reserveArcSlotMock = vi.fn();
const releaseArcSlotMock = vi.fn();

vi.mock("next/server", () => ({
  connection: vi.fn(async () => {}),
  after: vi.fn(() => {}),
}));

vi.mock("@/db/client", () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: async () => [{ address: `0x${"11".repeat(20)}` }],
      }),
    }),
  }),
  ensureDbWarm: async () => true,
}));

vi.mock("@/lib/session", () => ({
  requireSession: async () => ({ user: { id: "user-1" }, session: { id: "session-1" } }),
  refreshSessionFreshness: async () => {},
}));

vi.mock("@/lib/rate-limit", () => ({
  limitRequest: async () => null,
  clientIp: () => "127.0.0.1",
}));

vi.mock("@/lib/payment-pin", () => ({
  verifyCurrentPin: (...args: unknown[]) => verifyPinMock(...args),
}));

vi.mock("@/lib/mfa-passkey", () => ({
  verifyMfaPasskeyAssertion: (...args: unknown[]) => verifyPasskeyMock(...args),
}));

vi.mock("@/lib/verification-intents", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/verification-intents")>();
  return {
    ...actual,
    getVerificationIntentForOwner: (...args: unknown[]) => getIntentMock(...args),
    claimPendingIntentAtomically: (...args: unknown[]) => claimIntentMock(...args),
    refreshVerificationIntentSettlement: (...args: unknown[]) => refreshSettlementMock(...args),
    markIntentFailed: (...args: unknown[]) => markIntentFailedMock(...args),
  };
});

vi.mock("@/lib/arc-quota", () => ({
  reserveArcDailySlot: (...args: unknown[]) => reserveArcSlotMock(...args),
  releaseArcDailySlot: (...args: unknown[]) => releaseArcSlotMock(...args),
}));

vi.mock("@/lib/send-quote", () => ({
  evaluateSendQuote: (...args: unknown[]) => evaluateQuoteMock(...args),
}));

vi.mock("@/lib/payments", () => ({
  createPayment: (...args: unknown[]) => createPaymentMock(...args),
  toPaymentResponse: (row: unknown) => row,
}));

vi.mock("@/lib/send-deps", () => ({
  sendDeps: () => ({ escrow: `0x${"22".repeat(20)}` }),
  paymentView: () => ({}),
}));

vi.mock("@/lib/send-errors", () => ({
  sendErrorResponse: () => Response.json({ error: { code: "BAD_REQUEST", message: "refused" } }, { status: 400 }),
}));

vi.mock("@/lib/claim-bridge", () => ({
  processAndSyncPayment: async () => {},
}));

vi.mock("@/lib/auth", () => ({
  authEnv: () => ({ BETTER_AUTH_URL: "https://fazer.test" }),
}));

vi.mock("@/lib/app-lock", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/app-lock")>();
  return { ...real, requireAppLockReadAccess: vi.fn(async () => null) };
});

const INTENT_ID = "vi_redteam";
const baseIntent = {
  id: INTENT_ID,
  channel: "extension" as const,
  networkMode: "testnet" as const,
  recipientPlatform: "x",
  recipientHandleOrAddress: "alice",
  recipientAccountId: "12345",
  quotedFeeUnits: "0",
  quotedDebitUnits: "1000000",
  quotedReceiveUnits: "1000000",
  quotedSponsored: true,
  refundDays: 7,
  replyClaim: false,
  isPrivate: false,
  amount: "1",
  asset: "USDC",
  chain: "arc",
  status: "pending" as const,
  txHash: null,
  explorerUrl: null,
  errorMessage: null,
  expiresAt: new Date(Date.now() + 120_000).toISOString(),
  createdAt: new Date().toISOString(),
  executedAt: null,
};

const dbIntent = {
  ...baseIntent,
  idempotencyKey: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  expiresAt: new Date(Date.now() + 120_000),
  createdAt: new Date(),
  executedAt: null,
  userId: "user-1",
  paymentId: null,
};

async function executeIntent(body: unknown, networkMode?: string) {
  const { POST } = await import("@/app/api/verify/intents/[intentId]/execute/route");
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (networkMode) headers["x-fazer-network-mode"] = networkMode;
  return POST(
    new Request(`https://fazer.test/api/verify/intents/${INTENT_ID}/execute`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ intentId: INTENT_ID }) },
  );
}

describe("B/C. verification-intent execution: replay, tampering, and cross-mode bleed", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getIntentMock.mockResolvedValue({ intent: baseIntent, methods: { hasPasskey: true, hasPin: true } });
    claimIntentMock.mockResolvedValue({ ok: true, intent: dbIntent });
    verifyPinMock.mockResolvedValue({ ok: true });
    verifyPasskeyMock.mockResolvedValue({ ok: true });
    reserveArcSlotMock.mockResolvedValue({ sponsored: true, dayUtc: "2026-01-01" });
    evaluateQuoteMock.mockResolvedValue({
      canExecute: true,
      totalFeeUnits: "0",
      platformFeeUnits: "0",
      walletDebitUnits: "1000000",
      recipientReceiveUnits: "1000000",
    });
    createPaymentMock.mockResolvedValue({
      ok: true,
      payment: {
        id: "pay-1",
        route: "escrow",
        txHash: null,
      },
    });
    refreshSettlementMock.mockResolvedValue(undefined);
  });

  it("rejects a testnet intent when replayed under the wrong network header before any PIN/passkey or execution work", async () => {
    // Cross-mode bleed stays impossible however the mode arrives: an explicit mainnet header on a
    // testnet intent is a mismatch, exactly like a defaulted one was when mainnet was the default.
    const res = await executeIntent({ method: "pin", pin: "123456" }, "mainnet");
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("NETWORK_MODE_MISMATCH");
    expect(verifyPinMock).not.toHaveBeenCalled();
    expect(verifyPasskeyMock).not.toHaveBeenCalled();
    expect(claimIntentMock).not.toHaveBeenCalled();
    expect(createPaymentMock).not.toHaveBeenCalled();
  });

  it("exactly one of 16 concurrent executions wins the pending-to-verifying transition", async () => {
    let locked = false;
    claimIntentMock.mockImplementation(async () => {
      // Force overlap: a select-then-act implementation would let all 16 callers in here.
      await new Promise((resolve) => setTimeout(resolve, 2));
      if (locked) return { ok: false, reason: "already_used", status: "verifying" };
      locked = true;
      return { ok: true, intent: dbIntent };
    });

    const responses = await Promise.all(
      Array.from({ length: 16 }, () => executeIntent({ method: "passkey", assertion: "same-assertion" }, "testnet")),
    );
    const statuses = responses.map((r) => r.status).sort((a, b) => a - b);
    expect(statuses.filter((s) => s === 202 || s === 200)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(15);
    expect(createPaymentMock).toHaveBeenCalledTimes(1);
  });

  it("ignores tampered recipient/amount JSON fields and uses only the immutable server-side intent snapshot", async () => {
    const res = await executeIntent(
      {
        method: "passkey",
        assertion: "assertion",
        recipientHandleOrAddress: "mallory",
        recipientAccountId: "999999",
        amount: "999999",
        networkMode: "mainnet",
      },
      "testnet",
    );
    expect(res.status).toBe(202);
    expect(createPaymentMock).toHaveBeenCalledTimes(1);
    const input = createPaymentMock.mock.calls[0][2] as Record<string, unknown>;
    expect(input.handle).toBe("alice");
    expect(input.expectedAccountId).toBe("12345");
    expect(input.totalUnits).toBe(1_000_000n);
    // The fee snapshot is the quote's platform fee, passed explicitly so it can never drift from the quote.
    expect(input.platformFeeUnits).toBe(0n);
    expect(input.extraGasFeeUnits).toBe(0n);
    expect(input.networkMode).toBe("testnet");

    const { verificationIntentActionScope } = await import("@/lib/verification-intents");
    const verifiedScope = verifyPasskeyMock.mock.calls[0][1].actionScope as string;
    expect(verifiedScope).toBe(verificationIntentActionScope(baseIntent));
    for (const tampered of [
      { ...baseIntent, recipientHandleOrAddress: "mallory" },
      { ...baseIntent, recipientAccountId: "999999" },
      { ...baseIntent, amount: "2" },
      { ...baseIntent, quotedDebitUnits: "2000000" },
      { ...baseIntent, networkMode: "mainnet" as const },
    ]) {
      expect(verifiedScope).not.toBe(verificationIntentActionScope(tampered));
    }
  });

  it("passkey challenges are consumed atomically before signature verification and intent status uses one conditional UPDATE", () => {
    const passkeySrc = read("src/lib/mfa-passkey.ts");
    const verifyStart = passkeySrc.indexOf("export async function verifyMfaPasskeyAssertion");
    const verifyBody = passkeySrc.slice(verifyStart);
    const consumeAt = verifyBody.indexOf(".set({ consumedAt: now })");
    const signatureAt = verifyBody.indexOf("verifyAuthenticationResponse");
    expect(consumeAt).toBeGreaterThan(-1);
    expect(signatureAt).toBeGreaterThan(consumeAt);
    expect(passkeySrc).toContain("isNull(stepUpChallenges.consumedAt)");

    const intentSrc = read("src/lib/verification-intents.ts");
    // The claim predicate lives in claimableIntentWhere, applied inside the one consuming UPDATE.
    const whereStart = intentSrc.indexOf("export function claimableIntentWhere");
    const whereBody = intentSrc.slice(whereStart, intentSrc.indexOf("export async function claimPendingIntentAtomically"));
    expect(whereBody).toContain('eq(paymentVerificationIntents.status, "pending")');
    expect(whereBody).toContain("gt(paymentVerificationIntents.expiresAt");
    const claimStart = intentSrc.indexOf("export async function claimPendingIntentAtomically");
    const claimBody = intentSrc.slice(claimStart, intentSrc.indexOf("export async function cancelVerificationIntent"));
    expect(claimBody.indexOf(".update(paymentVerificationIntents)")).toBeLessThan(claimBody.indexOf(".select()"));
    expect(claimBody).toContain(".where(claimableIntentWhere(p, now))");
  });
});

// -----------------------------------------------------------------------------
// D. escrow claim state machine with a row-lock-shaped fake transaction
// -----------------------------------------------------------------------------

function paymentRow(overrides: Record<string, unknown> = {}) {
  const salt = `0x${"12".repeat(32)}` as Hex;
  const accountId = "12345";
  const key = recipientKeyForTest("x", accountId, salt);
  return {
    id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    networkMode: "testnet",
    route: "escrow",
    status: "held",
    recipientPlatform: "x",
    recipientAccountId: accountId,
    recipientHandle: "alice",
    escrowSalt: salt,
    escrowRecipientKey: key,
    escrowAddress: `0x${"22".repeat(20)}`,
    escrowDepositId: 7n,
    expiresAt: new Date(Date.now() + 3 * 60 * 60 * 1000),
    claimPasswordHash: null,
    claimPasswordAttempts: 0,
    claimPasswordLockedUntil: null,
    claimSignature: null,
    claimDeadline: null,
    claimedTo: null,
    claimChain: null,
    claimExternalAddress: null,
    ...overrides,
  };
}

function recipientKeyForTest(platform: "x", accountId: string, salt: Hex): Hex {
  return keccak256(encodePacked(["string", "uint64", "bytes32"], [platform, BigInt(accountId), salt]));
}

function fakeClaimDb(row: unknown) {
  let selectCount = 0;
  const tx = {
    execute: async () => [],
    select: () => ({
      from: () => ({
        where: () => {
          selectCount++;
          const rows = selectCount === 1 ? [row] : [];
          const query = Object.assign(Promise.resolve(rows), {
            for: async () => rows,
          });
          return query;
        },
      }),
    }),
    update: () => ({
      set: () => ({
        where: async () => [],
      }),
    }),
  };
  return {
    transaction: async (fn: (txArg: typeof tx) => Promise<unknown>) => fn(tx),
  };
}

describe("D. escrow claim/refund state machine", () => {
  it("refuses claims on refunded or claimed rows and refuses account-ID substitution", async () => {
    const { recipientKey, CLAIM_TTL_SECONDS: _ttl } = await import("@/lib/escrow");
    void _ttl;
    const originalRecipientKey = recipientKeyForTest;
    void originalRecipientKey;
    const makeRow = (overrides: Record<string, unknown> = {}) => {
      const salt = `0x${"12".repeat(32)}` as Hex;
      return paymentRow({ escrowRecipientKey: recipientKey("x", "12345", salt), ...overrides });
    };
    const { requestClaim } = await import("@/lib/claims");
    const signer = privateKeyToAccount(`0x${"01".repeat(32)}`);
    const deps = {
      signer,
      escrow: `0x${"22".repeat(20)}` as const,
      now: () => new Date(),
    };
    const base = {
      platform: "x" as const,
      accountId: "12345",
      paymentId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      to: `0x${"33".repeat(20)}` as const,
      networkMode: "testnet" as const,
    };
    for (const status of ["refunded", "claimed"]) {
      const result = await requestClaim(fakeClaimDb(makeRow({ status })) as never, deps as never, base as never);
      expect(result).toMatchObject({ ok: false, reason: "not_claimable" });
    }
    const wrongAccount = await requestClaim(fakeClaimDb(makeRow()) as never, deps as never, {
      ...base,
      accountId: "999999",
    } as never);
    expect(wrongAccount).toMatchObject({ ok: false, reason: "not_found" });
  });

  it("claim signing takes SELECT FOR UPDATE; relay submission/refund leases are conditional single-winner UPDATEs", () => {
    const claimsSrc = read("src/lib/claims.ts");
    const requestStart = claimsSrc.indexOf("export async function requestClaim");
    const requestBody = claimsSrc.slice(requestStart);
    expect(requestBody).toContain('.for("update")');
    expect(requestBody.indexOf('.for("update")')).toBeLessThan(requestBody.indexOf("claimSignature"));

    const relaySrc = read("src/lib/relay.ts");
    const leaseStart = relaySrc.indexOf("async function lease");
    const leaseBody = relaySrc.slice(leaseStart, relaySrc.indexOf("const claimReady"));
    expect(leaseBody).toContain(".update(payments)");
    expect(leaseBody).toContain(".returning()");
    expect(relaySrc).toContain("eq(payments.status, \"held\")");
    expect(relaySrc).toContain("isNull(payments.claimCircleTxId)");
    expect(relaySrc).toContain("isNull(payments.refundCircleTxId)");
  });
});

// -----------------------------------------------------------------------------
// E. financial amount coercion and integer math
// -----------------------------------------------------------------------------

describe("E. financial math coercion", () => {
  it("send schema rejects negative, zero, dust beyond 6 decimals, NaN, Infinity, exponent, padded, and numeric JSON amounts", async () => {
    const { sendRequest } = await import("@/lib/api/contract");
    const valid = {
      platform: "x",
      handle: "alice",
      idempotencyKey: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      refundDays: 7,
      replyClaim: false,
    };
    for (const amount of [
      "-1",
      "0",
      "0.0",
      "0.0000001",
      "NaN",
      "Infinity",
      "1e18",
      "1E-6",
      " 1",
      "1 ",
      "+1",
      ".1",
      "1.",
      1,
      1e18,
      null,
    ]) {
      expect(sendRequest.safeParse({ ...valid, amount }).success, String(amount)).toBe(false);
    }
    expect(sendRequest.safeParse({ ...valid, amount: "0.000001" }).success).toBe(true);
    expect(sendRequest.safeParse({ ...valid, amount: "999999999999999999999" }).success).toBe(true);
  });

  it("fee policy never lets gas/fee subtraction produce a negative recipient amount", async () => {
    const { computeActionFeePolicy } = await import("@/lib/gas-oracle");
    for (const inputAmountUnits of [1n, 999n, 1_000n, 4_000n]) {
      const quote = computeActionFeePolicy({
        action: "send",
        sourceChain: "base",
        inputAmountUnits,
        walletBalanceUnits: inputAmountUnits,
        sourceGasUsdcUnits: 4_000n,
        arcFreeSlotAvailable: false,
      });
      expect(quote.recipientReceiveUnits).toBe(0n);
      expect(quote.canExecute).toBe(false);
      expect(quote.blockCode).toBe("AMOUNT_BELOW_FEES");
    }
  });
});

// -----------------------------------------------------------------------------
// C/F. network binding and gas-tank economic controls
// -----------------------------------------------------------------------------

describe("C/F. network-bound approvals and gas-tank controls", () => {
  it("payment and transfer passkey action hashes are bound to the exact network mode", async () => {
    const { actionHash } = await import("@/lib/step-up");
    const payment = {
      type: "payment" as const,
      platform: "x" as const,
      handle: "alice",
      amountUnits: 1_000_000n,
      idempotencyKey: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    };
    const transfer = {
      type: "transfer" as const,
      kind: "crypto_send" as const,
      chain: "arc",
      recipient: `0x${"33".repeat(20)}`,
      amountUnits: 1_000_000n,
      idempotencyKey: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    };
    expect(actionHash({ ...payment, networkMode: "testnet" } as never)).not.toBe(
      actionHash({ ...payment, networkMode: "mainnet" } as never),
    );
    expect(actionHash({ ...transfer, networkMode: "testnet" } as never)).not.toBe(
      actionHash({ ...transfer, networkMode: "mainnet" } as never),
    );
  });

  it("challenge creation and both social/outbound verification paths propagate networkMode into the action hash", () => {
    const stepupRoute = read("src/app/api/passkey/step-up/route.ts");
    expect(stepupRoute).toContain("networkModeFromRequest");
    // The action builder moved to lib/step-up.ts (stepUpActionFromRequest) for the binding parity tests.
    expect(read("src/lib/step-up.ts")).toContain("networkMode: mode");

    const spendSrc = read("src/lib/spend.ts");
    expect(spendSrc).toContain("networkMode: p.networkMode");
    const outboundSrc = read("src/lib/outbound-spend.ts");
    const actionStart = outboundSrc.indexOf('type: "transfer"');
    const actionEnd = outboundSrc.indexOf("approval: p.approval", actionStart);
    expect(outboundSrc.slice(actionStart, actionEnd)).toContain("networkMode: mode");
  });

  it("relayer gas reservation serializes concurrent reservers cross-process before capacity is consumed", () => {
    const src = read("src/lib/relayer-engine.ts");
    const start = src.indexOf("export async function reserveRelayerGas");
    const end = src.indexOf("export async function consumeRelayerGas");
    const body = src.slice(start, end);
    expect(body).toContain("database.transaction");
    expect(body).toContain("pg_advisory_xact_lock");
    expect(body.indexOf("pg_advisory_xact_lock")).toBeLessThan(body.indexOf("checkRelayerHealth"));
    // A quote-time health snapshot is a preflight hint only; trusting it inside reservation would
    // reopen the concurrent-overbooking race.
    expect(body).not.toContain("input.health");
  });

  it("contract targets remain server-side constants, never client-supplied addresses", () => {
    for (const rel of [
      "src/app/api/send/crypto/route.ts",
      "src/app/api/send/fazer/route.ts",
      "src/app/api/bridge/burn/route.ts",
      "src/app/api/gateway/deposit/route.ts",
    ]) {
      const src = read(rel);
      expect(src).not.toMatch(/parsed\.data\.(router|usdc|tokenAddress|escrow|tokenMessenger)/);
      expect(src).toMatch(/cfg\.gaslessRouter|sourceCfg\.gaslessRouter/);
    }
  });
});
