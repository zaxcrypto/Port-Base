import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  signSwapQuotePayload,
  verifySwapQuoteToken,
  type SwapQuoteTokenPayload,
} from "./swap-quote-token";

/**
 * F-06 regression suite: quote tokens are bound to the user they were minted for and carry a
 * single-use jti, so a lifted or replayed quote can never execute twice or for another account.
 */

const TEST_SECRET = "test-swap-quote-secret-32chars!!";
const sign = (payload: SwapQuoteTokenPayload) => signSwapQuotePayload(payload, { secret: TEST_SECRET });
const verify = (token: string) => verifySwapQuoteToken(token, { secret: TEST_SECRET });

const executeRouteSource = readFileSync(join(process.cwd(), "src/app/api/swap/execute/route.ts"), "utf8");

const basePayload: SwapQuoteTokenPayload = {
  v: 1,
  userId: "user-1",
  jti: "jti-1",
  sellToken: "USDC",
  buyToken: "NVDA",
  sellAmount: "100",
  buyAmount: "0.52",
  slippageBps: 50,
  exp: Date.now() + 60_000,
};

describe("swap quote token binding (F-06)", () => {
  it("round-trips userId and jti", () => {
    const decoded = verify(sign(basePayload));
    expect(decoded?.userId).toBe("user-1");
    expect(decoded?.jti).toBe("jti-1");
  });

  it("rejects legacy tokens minted before user binding", () => {
    // A pre-F-06 token: validly signed but carrying no userId/jti at all.
    const legacy = { ...basePayload } as Record<string, unknown>;
    delete legacy.userId;
    delete legacy.jti;
    const token = signSwapQuotePayload(legacy as unknown as SwapQuoteTokenPayload, { secret: TEST_SECRET });
    expect(verify(token)).toBeNull();
  });

  it("rejects empty userId or jti fields", () => {
    expect(verify(sign({ ...basePayload, userId: "" }))).toBeNull();
    expect(verify(sign({ ...basePayload, jti: "" }))).toBeNull();
  });

  it("the execute route rejects a quote minted for a different user", () => {
    expect(executeRouteSource).toContain("quote.userId !== user.id");
  });

  it("the Postgres-backed claim is atomic insert-on-conflict, not a check-then-set race", () => {
    const moduleSource = readFileSync(join(process.cwd(), "src/lib/swap-quote-token.ts"), "utf8");
    expect(moduleSource).toContain(".onConflictDoNothing({ target: usedSwapQuoteJtis.jti })");
    // The single-use store lives in Postgres, not a per-instance Map: a replay on a different
    // Vercel instance hits the same primary key and loses the claim.
    expect(moduleSource).not.toContain("new Map");
  });

  it("the execute route claims the jti only after approval and before the execution gate", () => {
    const approvalPass = executeRouteSource.indexOf("if (!spend.ok) return spendFailureResponse(spend);");
    const claim = executeRouteSource.indexOf("claimSwapQuoteJti(db(), quote.jti", approvalPass);
    const gate = executeRouteSource.indexOf(".onConflictDoNothing()", claim);
    const earlyCheck = executeRouteSource.indexOf("isSwapQuoteJtiUsed(db(), quote.jti)");
    expect(earlyCheck).toBeGreaterThan(-1);
    expect(approvalPass).toBeGreaterThan(-1);
    expect(claim).toBeGreaterThan(approvalPass);
    expect(gate).toBeGreaterThan(claim);
  });
});
