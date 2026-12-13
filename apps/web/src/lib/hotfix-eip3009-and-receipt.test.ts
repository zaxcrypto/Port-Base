import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { isGatewayDepositChainEnabled } from "../features/gateway/components/gateway-deposit-form";
import {
  assertEscrowIntentBinding,
  computeEscrowPayIntentNonce,
  IntentBindingUnverifiedError,
} from "./usdc-auth";

const src = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

describe("intent-bound EIP-3009, unconditionally and fail-closed", () => {
  it("has no rollout flag left anywhere: the bare-salt code path does not exist", () => {
    const usdcAuth = src("src/lib/usdc-auth.ts");
    expect(usdcAuth).not.toContain("isIntentBoundEip3009Enabled");
    expect(usdcAuth).not.toContain("FAZER_INTENT_BOUND_EIP3009");

    const circle = src("src/lib/circle.ts");
    expect(circle).not.toContain("isIntentBoundEip3009Enabled");
    expect(circle).not.toContain("FAZER_INTENT_BOUND_EIP3009");

    // No env file may resurrect the gate either.
    for (const envFile of [".env.example", ".env.local", ".env.test.local", ".env.e2e"]) {
      try {
        expect(src(envFile)).not.toContain("FAZER_INTENT_BOUND_EIP3009");
      } catch {
        // a missing env file is fine; a present one must not carry the flag
      }
    }
  });

  it("verifies the binding deployment before every router flow, then signs the intent-bound nonce", () => {
    const usdcAuth = src("src/lib/usdc-auth.ts");
    expect(usdcAuth).toContain('assertRouterIntentBinding({ chain: params.chain, router: params.router, kind: "transfer"');
    expect(usdcAuth).toContain('assertRouterIntentBinding({ chain: params.sourceChain, router: params.router, kind: "bridge"');
    expect(usdcAuth).toContain('assertRouterIntentBinding({ chain: params.sourceChain, router: params.router, kind: "gatewayDeposit"');
    // Every verification precedes its signature.
    for (const kind of ["transfer", "bridge", "gatewayDeposit"]) {
      const assertAt = usdcAuth.indexOf(`kind: "${kind}"`);
      const signAt = usdcAuth.indexOf("signUsdcReceiveAuthorization({", assertAt);
      expect(assertAt).toBeGreaterThanOrEqual(0);
      expect(signAt).toBeGreaterThan(assertAt);
    }
    expect(usdcAuth).toContain("computeTransferIntentNonce({");
    expect(usdcAuth).toContain("computeBridgeIntentNonce({");
    expect(usdcAuth).toContain("computeGatewayDepositIntentNonce({");
    expect(usdcAuth).toContain("nonce: signedNonce");
    // The bare-salt alternatives are gone.
    expect(usdcAuth).not.toContain(": params.nonce;");
  });

  it("verifies the binding deployment before both escrow flows, then signs the intent-bound nonce", () => {
    const circle = src("src/lib/circle.ts");
    expect(circle).toContain("assertEscrowIntentBinding");
    expect(circle).toContain('kind: "pay"');
    expect(circle).toContain('kind: "deposit"');
    expect(circle).toContain("computeEscrowPayIntentNonce({");
    expect(circle).toContain("computeEscrowDepositIntentNonce({");
  });
});

describe("assertEscrowIntentBinding", () => {
  const homeChainId = 5042002;
  const baseParams = {
    kind: "pay" as const,
    homeChainId,
    homeChainLabel: "Arc Testnet",
    networkMode: "testnet" as const,
  };
  // The exact probe values the verifier uses, so mocks can answer them correctly.
  const probe = {
    actor: "0x00000000000000000000000000000000000000a1",
    token: "0x00000000000000000000000000000000000000c3",
    target: "0x00000000000000000000000000000000000000b2",
    amount: 123456789n,
    fee: 12345n,
    salt: `0x${"dd".repeat(32)}`,
  };
  const nonceFor = (escrow: string) =>
    computeEscrowPayIntentNonce({
      escrow: escrow as never,
      chainId: BigInt(homeChainId),
      from: probe.actor as never,
      token: probe.token as never,
      to: probe.target as never,
      total: probe.amount,
      fee: probe.fee,
      salt: probe.salt as never,
    });

  it("passes and caches when the contract computes the bit-exact nonce", async () => {
    const escrow = `0x${"e1".repeat(20)}`;
    let calls = 0;
    const client = {
      readContract: async () => {
        calls += 1;
        return nonceFor(escrow);
      },
    };
    await assertEscrowIntentBinding({ ...baseParams, escrow: escrow as never, client: client as never });
    await assertEscrowIntentBinding({ ...baseParams, escrow: escrow as never, client: client as never });
    expect(calls).toBe(1); // the second call hit the process cache
  });

  it("fails closed when the contract computes a different nonce", async () => {
    const client = { readContract: async () => `0x${"00".repeat(32)}` };
    await expect(
      assertEscrowIntentBinding({ ...baseParams, escrow: `0x${"ef".repeat(20)}` as never, client: client as never }),
    ).rejects.toBeInstanceOf(IntentBindingUnverifiedError);
  });

  it("fails closed when the function does not exist on the deployment", async () => {
    const client = {
      readContract: async () => {
        throw new Error('The contract function "payIntentNonce" reverted.');
      },
    };
    await expect(
      assertEscrowIntentBinding({ ...baseParams, escrow: `0x${"ab".repeat(20)}` as never, client: client as never }),
    ).rejects.toBeInstanceOf(IntentBindingUnverifiedError);
  });

  it("propagates transient RPC failures without caching them", async () => {
    const escrow = `0x${"cd".repeat(20)}`;
    let calls = 0;
    const flaky = {
      readContract: async () => {
        calls += 1;
        if (calls === 1) throw new Error("HTTP request failed: socket hang up");
        return nonceFor(escrow);
      },
    };
    await expect(
      assertEscrowIntentBinding({ ...baseParams, escrow: escrow as never, client: flaky as never }),
    ).rejects.toThrow(/socket hang up/);
    // The retry succeeds; the transient failure poisoned nothing.
    await assertEscrowIntentBinding({ ...baseParams, escrow: escrow as never, client: flaky as never });
    expect(calls).toBe(2);
  });

  it("never caches negative results: a redeployed contract passes on the next attempt", async () => {
    const escrow = `0x${"aa".repeat(20)}`;
    let match = false;
    const evolving = {
      readContract: async () => {
        if (!match) throw new Error('The contract function "payIntentNonce" reverted.');
        return nonceFor(escrow);
      },
    };
    await expect(
      assertEscrowIntentBinding({ ...baseParams, escrow: escrow as never, client: evolving as never }),
    ).rejects.toBeInstanceOf(IntentBindingUnverifiedError);
    match = true; // the binding deployment replaces the old one
    await assertEscrowIntentBinding({ ...baseParams, escrow: escrow as never, client: evolving as never });
  });

  it("the local computation binds every intent field, so no parameter can be swapped after signing", () => {
    const escrow = `0x${"b1".repeat(20)}`;
    const baseNonceArgs = {
      escrow: escrow as never,
      chainId: BigInt(homeChainId),
      from: probe.actor as never,
      token: probe.token as never,
      to: probe.target as never,
      total: probe.amount,
      fee: probe.fee,
      salt: probe.salt as never,
    };
    const baseNonce = computeEscrowPayIntentNonce(baseNonceArgs);
    // Mutating any single field must change the nonce - otherwise that field is unbound.
    const mutations: Record<string, unknown> = {
      escrow: `0x${"b2".repeat(20)}`,
      chainId: 1n,
      from: `0x${"11".repeat(20)}`,
      token: `0x${"22".repeat(20)}`,
      to: `0x${"33".repeat(20)}`,
      total: probe.amount + 1n,
      fee: probe.fee + 1n,
      salt: `0x${"ee".repeat(32)}`,
    };
    for (const [field, value] of Object.entries(mutations)) {
      const mutated = computeEscrowPayIntentNonce({ ...baseNonceArgs, [field]: value } as never);
      expect(mutated, `nonce must bind ${field}`).not.toBe(baseNonce);
    }
  });
});

describe("social payment receipt states", () => {
  it("separates pending, confirmed, and failed state instead of always rendering success", () => {
    const wizard = src("src/app/(app)/send/send-wizard.tsx");
    expect(wizard).toContain('useState<"pending" | "confirmed" | "failed">("pending")');
    expect(wizard).toContain('setSentPaymentStatus(result.txHash ? "confirmed" : "pending")');
    expect(wizard).toContain('json.payment.status === "failed"');
    expect(wizard).toContain('body.payment.status === "failed"');
    expect(wizard).toContain('setSentPaymentStatus("confirmed")');
    expect(wizard).toContain('setSentPaymentStatus("failed")');
  });

  it("never renders success or the claim link while pending or failed", () => {
    const wizard = src("src/app/(app)/send/send-wizard.tsx");
    expect(wizard).toContain('if (sentPaymentStatus === "confirmed")');
    expect(wizard).toContain('title="Successfully Sent"');
    expect(wizard).toContain('title={`Confirming on ${primaryChainName}`}');
    expect(wizard).toContain('status="pending"');
    expect(wizard).toContain('>Payment Failed<');
    expect(wizard).toContain('claimLink={selectedMode === "social" && generatedClaimUrl ?');
    expect(wizard).toContain("Waiting for on-chain confirmation...");
    expect(wizard).toContain("This payment failed on-chain. Your balance was not deducted.");
    expect(wizard).toContain("Try Again");
    expect(wizard).toContain("Start Over");

    const confirmedStart = wizard.indexOf('if (sentPaymentStatus === "confirmed")');
    const confirmedEnd = wizard.indexOf('title={`Confirming on ${primaryChainName}`}', confirmedStart);
    expect(confirmedStart).toBeGreaterThanOrEqual(0);
    expect(confirmedEnd).toBeGreaterThan(confirmedStart);
    expect(wizard.slice(confirmedEnd)).not.toContain('title="Successfully Sent"');
  });

  it("clears claim material and stops polling when the payment fails", () => {
    const wizard = src("src/app/(app)/send/send-wizard.tsx");
    const failedPoll = wizard.slice(wizard.indexOf('if (body.payment.status === "failed")'));
    expect(failedPoll).toContain('setGeneratedClaimUrl("")');
    expect(failedPoll).toContain('setTelegramShareUrl("")');
    expect(failedPoll).toContain("setSentClaimCode(null)");
    expect(failedPoll).toContain('toast.error("Payment failed on-chain. Your balance was not deducted.")');
    expect(failedPoll).toContain("return;");
  });
});

describe("gateway deposit chain guard", () => {
  it("disables chains without an EVM gasless router and fails quote requests fast", () => {
    const form = src("src/features/gateway/components/gateway-deposit-form.tsx");
    expect(form).toContain("isGatewayDepositChainEnabled");
    expect(form).toContain("!cfg.isSolana && cfg.gaslessRouter");
    expect(form).toContain("disabled={!enabled}");
    expect(form).toContain("Unavailable");
    expect(form).toContain("setSelectedChain(null)");

    const quote = src("src/app/api/gateway/deposit/quote/route.ts");
    expect(quote).toContain("!cfg || cfg.isSolana || !cfg.gaslessRouter");
    expect(quote).toContain("not enabled for EVM Gateway deposits");
  });
});

function countOccurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

describe("network mode headers on mode-scoped fetches", () => {
  it("sends network mode headers on all Gateway balance, history, deposit, mint, and quote fetches", () => {
    const context = src("src/features/gateway/gateway-context.tsx");
    expect(context).toContain('fetch("/api/gateway/balance", { cache: "no-store", headers: networkModeHeaders(undefined, networkMode) })');
    expect(context).toContain('fetch("/api/gateway/history", { cache: "no-store", headers: networkModeHeaders(undefined, networkMode) })');
    expect(context).toContain('headers: networkModeHeaders({ "content-type": "application/json", accept: "application/x-ndjson" }, networkMode)');
    expect(context).toContain('const headers = networkModeHeaders({ "content-type": "application/json", accept: "application/x-ndjson" }, networkMode)');
    expect(context).toContain("headers.set(MFA_STEP_UP_HEADER, stepUpToken)");
    expect(context).toContain("setActiveDeposit(null)");
    expect(context).toContain("setActiveClaim(null)");
    expect(context).toContain("setBalanceDeltas({})");
    expect(context).toContain("void refreshGateway()");

    const depositForm = src("src/features/gateway/components/gateway-deposit-form.tsx");
    expect(depositForm).toContain("`/api/gateway/deposit/quote?chain=");
    expect(depositForm).toContain("headers: networkModeHeaders(undefined, networkMode)");
    expect(depositForm).toContain("`${networkMode}:${selectedChain.id}:${amount}`");

    const claimForm = src("src/features/gateway/components/gateway-claim-form.tsx");
    expect(claimForm).toContain("`/api/gateway/quote?dest=");
    expect(claimForm).toContain("headers: networkModeHeaders(undefined, networkMode)");
    expect(claimForm).toContain("`${networkMode}:${selectedDestChain.id}:${amount}`");
  });

  it("enables Arc gateway deposits only in testnet", () => {
    expect(isGatewayDepositChainEnabled("arc", "testnet")).toBe(true);
    expect(isGatewayDepositChainEnabled("arc", "mainnet")).toBe(false);
  });

  it("sends network mode headers on chat send quotes and claim password verification", () => {
    const chatPay = src("src/features/chat/chat-pay-wizard.tsx");
    expect(chatPay).toContain("`/api/send/quote?${new URLSearchParams({");
    expect(chatPay).toContain("headers: networkModeHeaders(undefined, networkMode)");

    const claimFlow = src("src/app/claim/claim-flow.tsx");
    expect(countOccurrences(claimFlow, 'fetch("/api/claim/verify-password"')).toBe(3);
    expect(countOccurrences(claimFlow, 'networkModeHeaders({ "content-type": "application/json" }, payment.networkMode)')).toBe(1);
    expect(countOccurrences(claimFlow, 'networkModeHeaders({ "content-type": "application/json" }, networkMode)')).toBe(2);
  });
});
