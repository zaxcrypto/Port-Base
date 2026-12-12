import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ClaimedReceipt, ClaimStepper } from "./claim-flow";
import { TOKENIZED_STOCK_SEEDS } from "../../lib/tokenized-stocks";

const SRC = join(__dirname, "..", "..");
const read = (path: string) => readFileSync(join(SRC, path), "utf8");

describe("ClaimStepper terminal state", () => {
  it("renders all 3 green checkmarks when the claim is completed behind a password", () => {
    const html = renderToStaticMarkup(
      createElement(ClaimStepper, {
        isAuthenticated: true,
        isAuthStepConfirmed: true,
        requiresPassword: true,
        isPasswordVerified: true,
        isClaimCompleted: true,
      }),
    );
    // Three completed steps -> three check icons, and no numbered "2"/"3" step remains active.
    expect(html.match(/<svg[^>]*class="lucide lucide-check/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
    expect(html).not.toMatch(/>[23]</);
    expect(html).toContain("Claim address");
  });

  it("keeps the 2-step layout when no password is required", () => {
    const html = renderToStaticMarkup(
      createElement(ClaimStepper, {
        isAuthenticated: true,
        isAuthStepConfirmed: true,
        requiresPassword: false,
        isPasswordVerified: false,
        isClaimCompleted: false,
      }),
    );
    expect(html).toContain("Claim to address");
    expect(html).toMatch(/>2</);
    expect(html).not.toContain("Password");
  });
});

describe("ClaimedReceipt fee rows on Base Mainnet", () => {
  const baseReceipt = {
    settled: true,
    amount: "9.995",
    shortDest: "0x1234…abcd",
    displayDest: "0x1234000000000000000000000000000000000abcd",
    chainLabel: "Base",
    chainIcon: "/brand/base.svg",
    txHash: "0xabc" as string | null,
    explorerUrl: "https://basescan.org/tx/0xabc" as string | null,
    paymentId: "pay-1",
    networkMode: "mainnet" as const,
  };

  it("never renders Network Fee as 0.00 USDC on Base", () => {
    const html = renderToStaticMarkup(createElement(ClaimedReceipt, baseReceipt));
    expect(html).toContain("Base network gas");
    // The network fee row may never show the old "0.00 USDC" placeholder; the Fazer fee shows its rate.
    expect(html).not.toMatch(/>0\.00 USDC</);
    expect(html).not.toContain("Free · Sponsored");
    expect(html).toContain("(0.05%)");
  });

  it("renders the live gas and claim fee when the status API provides them", () => {
    const html = renderToStaticMarkup(
      createElement(ClaimedReceipt, {
        ...baseReceipt,
        networkFee: "0.000012 ETH",
        fazerFee: "0.005000 USDC (0.05%)",
      }),
    );
    expect(html).toContain("0.000012 ETH");
    expect(html).toContain("0.005000 USDC (0.05%)");
  });

  it("keeps Free · Sponsored on Arc Testnet", () => {
    const html = renderToStaticMarkup(
      createElement(ClaimedReceipt, {
        ...baseReceipt,
        chainLabel: "Arc Network",
        chainIcon: "/brand/arc.svg",
        explorerUrl: "https://testnet.arcscan.app/tx/0xabc",
        networkMode: "testnet",
      }),
    );
    expect(html).toContain("Free · Sponsored");
    expect(html).not.toContain("Base network gas");
  });
});

describe("ClaimedReceipt never shows a non-USDC asset as USDC", () => {
  const symbols = [...TOKENIZED_STOCK_SEEDS.map((s) => s.symbol), "ETH", "TST"];
  const receipt = (tokenSymbol: string | undefined, settled: boolean) =>
    createElement(ClaimedReceipt, {
      settled,
      amount: "0.001012",
      shortDest: "0x1234…abcd",
      displayDest: "0x1234000000000000000000000000000000000abcd",
      chainLabel: "Base",
      chainIcon: "/brand/base.svg",
      txHash: "0xabc",
      explorerUrl: "https://basescan.org/tx/0xabc",
      paymentId: "pay-1",
      networkMode: "mainnet" as const,
      tokenSymbol,
    });

  for (const symbol of symbols) {
    it(`settled receipt renders ${symbol} and never the string USDC`, () => {
      const html = renderToStaticMarkup(receipt(symbol, true));
      expect(html).toContain(`0.001012 ${symbol} delivered to 0x1234…abcd on Base.`);
      expect(html).toContain(`${symbol} (0.05%)`);
      expect(html).not.toContain("USDC");
    });

    it(`settling receipt renders ${symbol} and never the string USDC`, () => {
      const html = renderToStaticMarkup(receipt(symbol, false));
      expect(html).toContain(`0.001012 ${symbol} is settling to 0x1234…abcd on Base.`);
      expect(html).not.toContain("USDC");
    });
  }

  it("undefined tokenSymbol (legacy NULL row) still renders USDC", () => {
    const html = renderToStaticMarkup(receipt(undefined, true));
    expect(html).toContain("0.001012 USDC delivered to 0x1234…abcd on Base.");
    expect(html).toContain("0.001012 USDC");
  });
});

describe("chat payment bubble never shows a non-USDC asset as USDC", () => {
  it("chat-page-view renders the payment's own token icon, not the USDC logo", () => {
    const chat = read("features/chat/chat-page-view.tsx");
    expect(chat).toContain("<AssetTokenIcon symbol={pay.token}");
    const bubble = chat.slice(chat.indexOf("{/* Middle row:"), chat.indexOf("{/* Bottom row:"));
    expect(bubble).not.toContain("usdc-token.svg");
  });
});

describe("claim-flow stepper pinning source guards", () => {
  const flow = read("app/claim/claim-flow.tsx");

  it("AccountClaims pins the queued payment snapshot so the stepper cannot regress", () => {
    expect(flow).toContain("queuedSnapshots");
    expect(flow).toContain("const pinnedClaim = activeQueuedId ? (queued[activeQueuedId] ?? null) : null;");
    expect(flow).toContain("const pinnedSnapshot = activeQueuedId ? (queuedSnapshots[activeQueuedId] ?? null) : null;");
    expect(flow).toContain("const heroPayment = pinnedSnapshot ?? targetPayment;");
    expect(flow).toContain("const isPinnedCompleted = Boolean(pinnedClaim);");
    expect(flow).toContain("isAuthenticated={isPinnedCompleted ? true : isAuthenticated}");
    // The pinned receipt renders FIRST inside ClaimStepsCard, before auth/password checks.
    expect(flow.indexOf("{pinnedClaim ? (")).toBeLessThan(flow.indexOf(") : !isAuthenticated ? ("));
  });

  it("ClaimLink keeps the stepper visible and completed while the queued receipt shows", () => {
    expect(flow).toContain("queuedSnapshot");
    expect(flow).toContain('payment.status === "held" || payment.status === "pending" || Boolean(queued)');
    expect(flow).toContain("isAuthenticated={queued ? true : isAuthenticated}");
    expect(flow).toContain("queuedSnapshot?.requiresPassword ?? payment.requiresPassword");
  });

  it("the password expiry interval never runs while empty", () => {
    expect(flow).toContain("if (Object.keys(passwordExpireSeconds).length === 0) return;");
  });
});

describe("unlinked escrow vs pre-linked direct claim fee in payments.ts", () => {
  const src = read("lib/payments.ts");

  it("only unlinked escrow deposits carry the configurable claim fee", () => {
    expect(src).toContain("computeClaimFee(input.totalUnits - platformFeeUnits, mode, \"base\").feeUnits");
    expect(src).toContain("!recipient && mode === \"mainnet\"");
    expect(src).toContain("feeWithinContractCap(input.totalUnits, baseFeeUnits + claimFeeUnits)");
    // Direct deliveries keep the plain platform + gas fee: the claim fee enters feeUnits only
    // through the escrow-only claimFeeUnits term.
    expect(src).toContain("feeUnits: totalFeeUnits");
  });
});
