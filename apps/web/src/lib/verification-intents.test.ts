import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import type { Database } from "@/db/client";
import {
  formatCountdown,
  isIntentExpired,
  isVerifyResultMessage,
  resolveVerificationStartMode,
} from "./verification-intent-state";
import {
  claimableIntentWhere,
  claimPendingIntentAtomically,
  createVerificationIntent,
  evaluateIntentTransition,
  matchesIntentQuote,
  verificationIntentActionScope,
} from "./verification-intents";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

describe("payment verification intents", () => {
  it("pure helpers enforce expiry, smart mode, countdown, and strict result messages", () => {
    expect(isIntentExpired(100, 99)).toBe(false);
    expect(isIntentExpired(100, 100)).toBe(true);
    expect(resolveVerificationStartMode({ hasPasskey: true, hasPin: true }, true)).toBe("passkey");
    expect(resolveVerificationStartMode({ hasPasskey: true, hasPin: true }, false)).toBe("pin");
    expect(resolveVerificationStartMode({ hasPasskey: false, hasPin: true }, true)).toBe("pin");
    expect(resolveVerificationStartMode({ hasPasskey: false, hasPin: false }, true)).toBe("setup");
    expect(formatCountdown(61_000)).toBe("1:01");
    expect(formatCountdown(0)).toBe("0:00");
    expect(formatCountdown(-1)).toBe("0:00");
    expect(isVerifyResultMessage({ type: "fazer/verify-result", intentId: "vi_1", status: "executed", txHash: null, explorerUrl: null })).toBe(true);
    expect(isVerifyResultMessage({ type: "fazer/verify-result", intentId: "vi_1", status: "pending", txHash: null, explorerUrl: null })).toBe(false);
  });

  it("rejects every fee increase or debit/receive drift from the approved quote", () => {
    const snapshot = { quotedFeeUnits: "4000", quotedDebitUnits: "1004000", quotedReceiveUnits: "1000000" };
    const quote = { totalFeeUnits: "4000", walletDebitUnits: "1004000", recipientReceiveUnits: "1000000", canExecute: true };
    expect(matchesIntentQuote(snapshot, quote)).toBe(true);
    expect(matchesIntentQuote(snapshot, { ...quote, totalFeeUnits: "4001" })).toBe(false);
    expect(matchesIntentQuote(snapshot, { ...quote, walletDebitUnits: "1004001" })).toBe(false);
    expect(matchesIntentQuote(snapshot, { ...quote, recipientReceiveUnits: "999999" })).toBe(false);
    expect(matchesIntentQuote(snapshot, { ...quote, canExecute: false })).toBe(false);
    expect(matchesIntentQuote({ ...snapshot, quotedFeeUnits: "0" }, quote)).toBe(false);
  });

  it("evaluates single-use lifecycle transitions deterministically", () => {
    const future = new Date(10_000);
    expect(evaluateIntentTransition(null, new Date(0))).toEqual({ ok: false, reason: "not_found" });
    expect(evaluateIntentTransition({ status: "pending", expiresAt: future }, new Date(0))).toEqual({ ok: true });
    expect(evaluateIntentTransition({ status: "pending", expiresAt: future }, new Date(10_000))).toEqual({ ok: false, reason: "expired" });
    expect(evaluateIntentTransition({ status: "cancelled", expiresAt: future }, new Date(0))).toEqual({ ok: false, reason: "cancelled" });
    expect(evaluateIntentTransition({ status: "verifying", expiresAt: future }, new Date(0))).toEqual({ ok: false, reason: "already_used", status: "verifying" });
    expect(evaluateIntentTransition({ status: "executed", expiresAt: future }, new Date(0))).toEqual({ ok: false, reason: "already_used", status: "executed" });
  });

  it("server engine binds owner and claims pending intents atomically", () => {
    const engine = read("src/lib/verification-intents.ts");
    expect(engine).toContain("eq(paymentVerificationIntents.id, p.intentId)");
    expect(engine).toContain("eq(paymentVerificationIntents.userId, p.userId)");
    expect(engine).toContain('eq(paymentVerificationIntents.status, "pending")');
    expect(engine).toContain("gt(paymentVerificationIntents.expiresAt, now)");
    expect(engine).toContain("claimableIntentWhere(p, now)");
    expect(engine).toContain(".returning()");
    expect(engine).toContain('set({ status: "verifying" })');
    expect(engine).toContain("VERIFICATION_INTENT_TTL_MS");
    expect(engine).toContain("amountUnits <= 0n");
  });

  it("binds the snapshotted asset into the approval scope, USDC hash unchanged", () => {
    // The scope hash lists the immutable snapshot; the asset column is part of it, so an
    // approval for a USDC intent can never execute as another asset.
    const engine = read("src/lib/verification-intents.ts");
    expect(engine).toContain("intent.asset");
    const base = {
      id: "vi_1", channel: "extension", networkMode: "mainnet", recipientPlatform: "x",
      recipientHandleOrAddress: "alice", recipientAccountId: "1", amount: "1",
      asset: "USDC", chain: "base", refundDays: 7, replyClaim: false, isPrivate: false,
      expiresAt: new Date(0).toISOString(), quotedFeeUnits: "0", quotedDebitUnits: "1000000",
      quotedReceiveUnits: "1000000", quotedSponsored: false,
    } as Parameters<typeof verificationIntentActionScope>[0];
    const usdc = verificationIntentActionScope(base);
    // Same snapshot re-evaluates to the same scope (deterministic), and any asset swap differs.
    expect(verificationIntentActionScope({ ...base })).toBe(usdc);
    expect(verificationIntentActionScope({ ...base, asset: "ETH" })).not.toBe(usdc);
    expect(verificationIntentActionScope({ ...base, asset: "MCD" })).not.toBe(usdc);
  });

  it("verification panel uses canonical FDS controls without navigation or balance leaks", () => {
    const view = read("src/app/verify/[intentId]/verify-intent-view.tsx");
    expect(view).toContain("FazerMark3D");
    expect(view).toContain("PinPad");
    expect(view).toContain("FazerBootScreen");
    expect(view).toContain("Verify with Passkey");
    expect(view).toContain("Use 6-digit Payment PIN instead");
    expect(view).toContain("Use Passkey instead");
    expect(view).toContain("Use your 6-digit Payment PIN below.");
    expect(view).toContain("useInPlainView(controlsEl, onAnotherSite)");
    expect(view).toContain("disabled={verifying || cancelling || blockedByOcclusion}");
    expect(view).toContain("window.parent.postMessage(result, ancestor)");
    expect(view).toContain("window.opener.postMessage(result, window.location.origin)");
    expect(view).toContain("telegram?.WebApp?.close");
    expect(view).not.toContain('"*"');
    expect(view).not.toContain("Only a passkey approves here");
    expect(view).not.toContain("TabBar");
    expect(view).not.toContain("AppShell");
    expect(view).not.toContain("WalletShell");
    expect(view).not.toContain("wallet balance");
  });

  it("routes, app lock exemption, CSP, and wizard integration are wired", () => {
    const create = read("src/app/api/verify/intents/route.ts");
    expect(create).toContain("sendDeps(mode)");
    expect(create).toContain("deps.lookup");
    expect(create).not.toContain("sendDeps().");
    const execute = read("src/app/api/verify/intents/[intentId]/execute/route.ts");
    expect(execute).toContain("verifyCurrentPin");
    expect(execute).toContain("verifyMfaPasskeyAssertion");
    expect(execute).toContain("claimPendingIntentAtomically");
    expect(execute).toContain("sendDeps(mode)");
    expect(execute).not.toContain("sendDeps()");
    expect(execute).toContain("sendErrorResponse(result");
    expect(execute).toContain("verifiedMfaMethod: parsed.data.method");
    expect(execute).toContain("onAnotherSite: false");
    expect(execute).toContain("INTENT_ALREADY_USED");
    const session = read("src/components/session.tsx");
    expect(session).toContain('pathname.startsWith("/verify/")');
    const config = read("next.config.ts");
    expect(config).toContain('source: "/verify/:path*"');
    expect(config).toContain("frame-ancestors 'self' chrome-extension: https:");
    const wizard = read("src/app/(app)/send/send-wizard.tsx");
    expect(wizard).toContain('fetch("/api/verify/intents"');
    expect(wizard).toContain("<VerifyIntentView");
    expect(wizard).toContain("<span>Continue on Fazer</span>");
    expect(wizard).not.toContain("Approve on Fazer");
  });
});

describe("expired / replayed intent claims", () => {
  const dialect = new PgDialect();
  const render = (where: ReturnType<typeof claimableIntentWhere>) => dialect.sqlToQuery(where!);

  it("decides owner, pending status and expiry inside the claim statement, on the app clock", () => {
    const now = new Date("2026-01-01T00:00:00.000Z");
    const q = render(claimableIntentWhere({ intentId: "vi_a", userId: "u1", now }, now));
    expect(q.sql).toContain('"payment_verification_intents"."id" = $1');
    expect(q.sql).toContain('"payment_verification_intents"."user_id" = $2');
    expect(q.sql).toContain('"payment_verification_intents"."status" = $3');
    expect(q.sql).toContain('"payment_verification_intents"."expires_at" > $4');
    expect(q.params).toEqual(["vi_a", "u1", "pending", now.toISOString()]);
    expect(q.sql).not.toContain("now()");
  });

  it("without an injected clock the database clock must also agree (either clock expiring rejects)", () => {
    const now = new Date();
    const q = render(claimableIntentWhere({ intentId: "vi_a", userId: "u1" }, now));
    expect(q.sql).toContain('"payment_verification_intents"."expires_at" > $4');
    expect(q.sql).toContain('"payment_verification_intents"."expires_at" > now()');
  });

  type Row = { id: string; userId: string; status: string; expiresAt: Date };
  function fakeDb(row: Row | null, claimable: boolean) {
    const updates: Array<Record<string, unknown>> = [];
    const db = {
      update: () => ({
        set: (values: Record<string, unknown>) => {
          updates.push(values);
          return {
            where: () => {
              const result = values.status === "verifying" && claimable && row ? [{ ...row, status: "verifying" }] : [];
              return Object.assign(Promise.resolve(result), { returning: () => Promise.resolve(result) });
            },
          };
        },
      }),
      select: () => ({ from: () => ({ where: () => ({ limit: () => Promise.resolve(row ? [row] : []) }) }) }),
    } as unknown as Database;
    return { db, updates };
  }

  it("rejects an expired pending intent with 'expired' and marks it expired, never claiming it", async () => {
    const now = new Date("2026-01-01T00:10:00.000Z");
    const row = { id: "vi_a", userId: "u1", status: "pending", expiresAt: new Date("2026-01-01T00:05:00.000Z") };
    const { db, updates } = fakeDb(row, false);
    expect(await claimPendingIntentAtomically(db, { intentId: "vi_a", userId: "u1", now })).toMatchObject({ ok: false, reason: "expired" });
    expect(updates.map((u) => u.status)).toEqual(["verifying", "expired"]);
  });

  it("claims a valid unexpired intent once and refuses the replay as already used", async () => {
    const now = new Date("2026-01-01T00:01:00.000Z");
    const row = { id: "vi_a", userId: "u1", status: "pending", expiresAt: new Date("2026-01-01T00:05:00.000Z") };
    const first = await claimPendingIntentAtomically(fakeDb(row, true).db, { intentId: "vi_a", userId: "u1", now });
    expect(first).toMatchObject({ ok: true, intent: { status: "verifying" } });
    const replay = await claimPendingIntentAtomically(fakeDb({ ...row, status: "verifying" }, false).db, { intentId: "vi_a", userId: "u1", now });
    expect(replay).toMatchObject({ ok: false, reason: "already_used", status: "verifying" });
  });

  it("treats the exact expiry instant as expired", () => {
    const at = new Date("2026-01-01T00:05:00.000Z");
    expect(evaluateIntentTransition({ status: "pending", expiresAt: at }, at)).toEqual({ ok: false, reason: "expired" });
  });
});

describe("intent amount precision", () => {
  const neverInserts = { insert: () => { throw new Error("must not insert"); } } as unknown as Database;
  const base = {
    userId: "u1", channel: "extension" as const, networkMode: "mainnet" as const, recipientPlatform: "x",
    recipientHandleOrAddress: "alice", recipientAccountId: "12345", quotedFeeUnits: "0",
    quotedDebitUnits: "500000000000000000", quotedReceiveUnits: "500000000000000000",
    quotedSponsored: false, chain: "base",
  };

  it("rejects digits past the asset precision instead of letting parseUnits round them away", async () => {
    await expect(createVerificationIntent(neverInserts, { ...base, asset: "ETH", amount: "0.1234567890123456789" })).rejects.toThrow(/at most 18 decimal places/);
    await expect(createVerificationIntent(neverInserts, { ...base, amount: "1.0000001" })).rejects.toThrow(/at most 6 decimal places/);
  });
});
