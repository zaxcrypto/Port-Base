import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { signSwapQuotePayload, verifySwapQuoteToken } from "./swap-quote-token";
import { swapErrorCleanup, swapGateDecision } from "./swap-gate";

/**
 * Red-team regression suite for the swap execution audit findings:
 * F1 cross-network daily-limit bypass, F2 partial-execution envelope release,
 * F3 missing idempotency execution gate, F4 unsigned forgeable quote tokens.
 */

const TEST_SECRET = "test-swap-quote-secret-32chars!!";
const sign = (payload: Parameters<typeof signSwapQuotePayload>[0]) => signSwapQuotePayload(payload, { secret: TEST_SECRET });
const verify = (token: string) => verifySwapQuoteToken(token, { secret: TEST_SECRET });

const executeRouteSource = readFileSync(join(process.cwd(), "src/app/api/swap/execute/route.ts"), "utf8");
const quoteRouteSource = readFileSync(join(process.cwd(), "src/app/api/swap/quote/route.ts"), "utf8");

const basePayload = {
  v: 1,
  userId: "user-victim",
  jti: "jti-victim-1",
  sellToken: "USDC",
  buyToken: "NVDA",
  sellAmount: "100",
  buyAmount: "0.52",
  slippageBps: 50,
  exp: Date.now() + 60_000,
};

describe("F4: forgeable swap quote tokens are rejected", () => {
  it("an unsigned base64 JSON token (the pre-fix format) no longer verifies", () => {
    // Exactly what an attacker crafts: plain base64 of arbitrary JSON, no signature.
    const forged = Buffer.from(JSON.stringify({ ...basePayload, slippageBps: 4900 })).toString("base64url");
    expect(verify(forged)).toBeNull();
  });

  it("a token with a tampered payload byte is rejected even though the shape is valid", () => {
    const good = sign(basePayload);
    const [body, sig] = good.split(".");
    const decoded = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    // Attacker rewrites the sell amount upward and reattaches the original signature.
    decoded.sellAmount = "100000";
    const tampered = `${Buffer.from(JSON.stringify(decoded)).toString("base64url")}.${sig}`;
    expect(verify(tampered)).toBeNull();
  });

  it("a token signed under a different secret is rejected", () => {
    const foreign = signSwapQuotePayload(basePayload, { secret: "attacker-controlled-secret-0000" });
    expect(verify(foreign)).toBeNull();
  });

  it("a slippage-widened rewrite of a real quote is rejected without the server secret", () => {
    const [body] = sign(basePayload).split(".");
    const victimFields = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    // The attack: keep the victim's valid quote but widen slippage to 50% for a sandwich-class fill.
    victimFields.slippageBps = 5000;
    victimFields.buyAmount = "0.000001";
    const unsignedRewrite = Buffer.from(JSON.stringify(victimFields)).toString("base64url");
    expect(verify(unsignedRewrite)).toBeNull();
  });

  it("validly signed tokens round-trip every bound field", () => {
    const token = sign({ ...basePayload, provider: "lifi" });
    const decoded = verify(token);
    expect(decoded?.sellToken).toBe("USDC");
    expect(decoded?.buyToken).toBe("NVDA");
    expect(decoded?.sellAmount).toBe("100");
    expect(decoded?.slippageBps).toBe(50);
    expect(decoded?.provider).toBe("lifi");
  });

  it("malformed tokens are rejected rather than throwing", () => {
    expect(verify("")).toBeNull();
    expect(verify("not-a-token")).toBeNull();
    expect(verify("a.b.c")).toBeNull();
    expect(verify(".sig")).toBeNull();
    expect(verify(`${Buffer.from("not json").toString("base64url")}.x`)).toBeNull();
  });

  it("both quote-route mint sites sign instead of emitting plain base64", () => {
    expect(quoteRouteSource).not.toContain('quoteToken: Buffer.from(JSON.stringify(payload)).toString("base64url")');
    expect(quoteRouteSource.match(/signSwapQuotePayload/g)?.length).toBeGreaterThanOrEqual(3);
  });

  it("the execute route verifies the HMAC and never falls back to raw decoding", () => {
    expect(executeRouteSource).toContain("verifySwapQuoteToken(parsed.data.quoteToken)");
    expect(executeRouteSource).not.toContain("parseReferenceSwapQuoteToken");
    expect(executeRouteSource).not.toContain('Buffer.from(JSON.stringify(payload)).toString("base64url")');
  });
});

describe("F1: cross-network daily-limit bypass is closed", () => {
  it("the execute route rejects non-mainnet modes before any execution work", () => {
    const rejection = executeRouteSource.indexOf('"Swaps are only available on mainnet."');
    const firstSpend = executeRouteSource.indexOf("const spend = await authorizeAndReserveSpend");
    expect(rejection).toBeGreaterThan(-1);
    expect(firstSpend).toBeGreaterThan(-1);
    expect(rejection).toBeLessThan(firstSpend);
  });
});

describe("F2: partial-execution no longer releases the daily-limit envelope", () => {
  it("funds moved means the envelope stays spent and the key stays burned", () => {
    const cleanup = swapErrorCleanup(true);
    expect(cleanup.releaseEnvelope).toBe(false);
    expect(cleanup.gateAction).toBe("mark_failed");
  });

  it("nothing executed means the envelope and the key both reset for a clean retry", () => {
    const cleanup = swapErrorCleanup(false);
    expect(cleanup.releaseEnvelope).toBe(true);
    expect(cleanup.gateAction).toBe("delete");
  });

  it("the route marks fundsMoved immediately after the first leg executes", () => {
    const leg1Catch = executeRouteSource.indexOf("fundsMoved = true;");
    const leg2Attempt = executeRouteSource.indexOf("const leg2 = await executeSingleHopSwap");
    expect(leg1Catch).toBeGreaterThan(-1);
    expect(leg2Attempt).toBeGreaterThan(-1);
    expect(leg1Catch).toBeLessThan(leg2Attempt);
  });
});

describe("F3: retried executions can never swap twice", () => {
  const fingerprint = "swap:USDC:NVDA:100:gate";
  const completedRow = {
    status: "completed",
    txHash: "0xabc123",
    requestFingerprint: fingerprint,
    buyAmount: "0.52",
  };

  it("a completed row with matching parameters returns the original outcome idempotently", () => {
    const decision = swapGateDecision(completedRow, fingerprint);
    expect(decision.kind).toBe("idempotent_success");
    if (decision.kind === "idempotent_success") {
      expect(decision.txHash).toBe("0xabc123");
      expect(decision.buyAmount).toBe("0.52");
    }
  });

  it("the same key with different parameters conflicts instead of executing", () => {
    const decision = swapGateDecision(completedRow, "swap:USDC:NVDA:999999:gate");
    expect(decision.kind).toBe("conflict_different_params");
  });

  it("a pending row means exactly one worker owns the execution", () => {
    const decision = swapGateDecision({ status: "pending", txHash: null, requestFingerprint: fingerprint }, fingerprint);
    expect(decision.kind).toBe("in_progress");
  });

  it("a missing or failed row fails closed", () => {
    expect(swapGateDecision(undefined, fingerprint).kind).toBe("failed_before");
    expect(swapGateDecision({ status: "failed", txHash: null, requestFingerprint: fingerprint }, fingerprint).kind).toBe("failed_before");
  });

  it("the route inserts the gate row before any venue quote or on-chain work", () => {
    const gateInsert = executeRouteSource.indexOf("onConflictDoNothing");
    const firstExecution = executeRouteSource.indexOf("executeSingleHopSwap({");
    expect(gateInsert).toBeGreaterThan(-1);
    expect(firstExecution).toBeGreaterThan(-1);
    expect(gateInsert).toBeLessThan(firstExecution);
  });

  it("the success path updates the gate row instead of inserting a duplicate receipt", () => {
    expect(executeRouteSource).toContain(".update(payments)");
    expect(executeRouteSource).toContain("gateRowId");
    // The non-gated fallback insert only fires for requests without a UUID key.
    const gateUpdate = executeRouteSource.indexOf("if (gateRowId) {");
    const fallbackInsert = executeRouteSource.indexOf("idempotencyKey: randomUUID()");
    expect(gateUpdate).toBeGreaterThan(-1);
    expect(fallbackInsert).toBeGreaterThan(gateUpdate);
  });
});

describe("F5: a failed post-broadcast callback can never trigger a double broadcast", () => {
  const relayerSource = readFileSync(join(process.cwd(), "src/lib/relayer-engine.ts"), "utf8");

  it("onTxHash errors are caught inside the broadcast path and the receipt wait continues", () => {
    const callback = relayerSource.indexOf("await params.onTxHash?.(txHash);");
    expect(callback).toBeGreaterThan(-1);
    // The callback is wrapped so a persistence failure after a successful broadcast surfaces as a
    // log line, not as a thrown error the caller would retry into a second financially-material tx.
    const before = relayerSource.slice(Math.max(0, callback - 500), callback);
    expect(before).toContain("try {");
    const after = relayerSource.slice(callback, callback + 700);
    expect(after).toContain("catch (recordErr)");
    expect(after).toContain("continuing to receipt");
  });
});

describe("F6: swap receipts no longer double-count against the unified daily limit", () => {
  const outboundSource = readFileSync(join(process.cwd(), "src/lib/outbound-spend.ts"), "utf8");
  const paymentsSource = readFileSync(join(process.cwd(), "src/lib/payments.ts"), "utf8");

  it("the social-spent sum excludes swap receipt rows in both accounting paths", () => {
    // A completed USDC-sell swap row used to sum into the social envelope on top of its
    // daily_spend reservation - the same dollars counted twice for users enforcing internal limits.
    expect(outboundSource).toContain("isNull(payments.buyToken)");
    expect(paymentsSource).toContain("isNull(payments.buyToken)");
    // The exclusion sits on the where clause that feeds the social-spent sum, not some other query.
    const outIdx = outboundSource.indexOf("getSocialSpentLast24h");
    const outExclusion = outboundSource.indexOf("isNull(payments.buyToken)", outIdx);
    expect(outExclusion).toBeGreaterThan(outIdx);
    expect(outExclusion - outIdx).toBeLessThan(1500);
  });
});

describe("production outage hardening: gate insert failures are never silent conflicts", () => {
  it("the gate insert distinguishes a real database error from a genuine conflict", () => {
    const source = readFileSync(join(process.cwd(), "src/app/api/swap/execute/route.ts"), "utf8");
    // The catch must produce null (an error), not an empty array (a conflict): an empty
    // result is the unique-violation path, anything thrown is a bug or an infra fault.
    const gateCatch = source.indexOf("swap execution gate insert failed");
    expect(gateCatch).toBeGreaterThan(-1);
    expect(source.slice(gateCatch, gateCatch + 200)).toContain("return null");
    // A thrown insert error answers 500 and releases the envelope - never a fake 409.
    const nullBranch = source.indexOf("inserted === null");
    expect(nullBranch).toBeGreaterThan(-1);
    expect(source.slice(nullBranch, nullBranch + 400)).toContain("releaseReservedSpend");
    expect(source.slice(nullBranch, nullBranch + 400)).toContain('500, "INTERNAL"');
    // The conflict decision only runs when the insert returned zero rows without throwing.
    expect(source.indexOf("inserted.length === 0")).toBeGreaterThan(nullBranch);
  });

  it("a sell token without a contract address is rejected before the gate insert", () => {
    const source = readFileSync(join(process.cwd(), "src/app/api/swap/execute/route.ts"), "utf8");
    const guard = source.indexOf("!sellMetaGate?.address");
    expect(guard).toBeGreaterThan(-1);
    expect(source.indexOf(".insert(payments)", guard)).toBeGreaterThan(guard);
    expect(source.slice(guard, guard + 400)).toContain("releaseReservedSpend");
  });

  it("asset-send pending-row insert errors surface as 500, not fake conflicts", () => {
    const source = readFileSync(join(process.cwd(), "src/lib/base-asset-send.ts"), "utf8");
    expect(source).toContain("fazer transfer pending-row insert failed");
    expect(source).toContain("crypto transfer pending-row insert failed");
    expect(source).not.toContain('.catch(() => "duplicate" as const)');
  });
});
