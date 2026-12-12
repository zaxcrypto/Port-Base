import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { isGatewayDepositChainEnabled } from "../features/gateway/components/gateway-deposit-form";
import { isIntentBoundEip3009Enabled } from "./usdc-auth";

const src = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

describe("intent-bound EIP-3009 rollout flag", () => {
  it("defaults off and enables only for the exact true flag", () => {
    expect(isIntentBoundEip3009Enabled({})).toBe(false);
    expect(isIntentBoundEip3009Enabled({ FAZER_INTENT_BOUND_EIP3009: "1" })).toBe(false);
    expect(isIntentBoundEip3009Enabled({ FAZER_INTENT_BOUND_EIP3009: "false" })).toBe(false);
    expect(isIntentBoundEip3009Enabled({ FAZER_INTENT_BOUND_EIP3009: "true" })).toBe(true);
  });

  it("signs legacy router and escrow nonces by default, with intent binding behind the flag", () => {
    const usdcAuth = src("src/lib/usdc-auth.ts");
    expect(usdcAuth.match(/isIntentBoundEip3009Enabled\(\)/g)).toHaveLength(3);
    expect(usdcAuth).toContain(": params.nonce;");
    expect(usdcAuth).toContain("nonce: signedNonce");
    expect(usdcAuth).toContain("nonce: params.nonce");

    const circle = src("src/lib/circle.ts");
    expect(circle.match(/isIntentBoundEip3009Enabled\(\)/g)).toHaveLength(2);
    expect(circle).toContain(": salt,");
    expect(circle).toContain("computeEscrowPayIntentNonce");
    expect(circle).toContain("computeEscrowDepositIntentNonce");
    expect(circle).toContain("auth.salt");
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
