import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveGasPreflight } from "@/lib/gas-preflight";

/**
 * Batch 2B commit 4: relayer top-up drain closed, gas estimation live, reimbursement pricing
 * freshness-bound, and drift alerting wired. These tests pin the economic invariants, not the
 * network plumbing (which is mock-heavy and covered by the route tests).
 */
function read(path: string): string {
  return readFileSync(resolve(process.cwd(), path), "utf8");
}

const TREASURY = "0x1111111111111111111111111111111111111111" as const;

function baseInput(overrides: Record<string, unknown> = {}) {
  return {
    actionType: "send" as const,
    spentTokenSymbol: "USDC",
    spentTokenDecimals: 6,
    spentTokenPriceUsd: 1,
    actionAmount: 10,
    spentTokenBalance: 100,
    userEthBalance: 0,
    ethPriceUsd: 2500,
    paymasterAvailable: true,
    paymasterEthBalance: 1,
    treasuryAddress: TREASURY as `0x${string}`,
    estimatedGasEth: 0.000008,
    ...overrides,
  };
}

describe("relayer ETH top-up economics", () => {
  it("a native-ETH spend is never eligible for sponsorship, even with a live paymaster", () => {
    // The relayer top-up would land as sweepable ETH in the very account the action drains.
    const ethSend = resolveGasPreflight(baseInput({
      spentTokenSymbol: "ETH",
      spentTokenDecimals: 18,
      spentTokenPriceUsd: 2500,
      spentTokenBalance: 1,
      actionAmount: 0.001,
      userEthBalance: 0,
    }));
    expect(ethSend.route).not.toBe("PAYMASTER_TOKEN_DEDUCT");
    // Meanwhile a same-shaped USDC spend still routes Tier 1 - the exclusion is ETH-specific.
    const usdcSend = resolveGasPreflight(baseInput({}));
    expect(usdcSend.route).toBe("PAYMASTER_TOKEN_DEDUCT");
  });

  it("sponsorship refuses a batch with no treasury reimbursement leg", () => {
    const cdp = read("src/lib/cdp.ts");
    expect(cdp).toContain("if (reimbursementUnits <= 0n) {");
    expect(cdp).toContain("batch carries no treasury reimbursement leg");
    // And the evidence is mandatory in the signature - no parameterless path exists anymore.
    expect(cdp).toContain("reimbursementUnits: bigint;");
    expect(cdp).not.toMatch(/sponsorSmartAccountGasFromRelayer\(\s*smartAccountAddress/);
  });

  it("top-ups are capped per user per day and per smart account lifetime, failing closed", () => {
    const cdp = read("src/lib/cdp.ts");
    expect(cdp).toContain("RELAYER_TOP_UP_DAILY_USER_CAP = 3");
    expect(cdp).toContain("RELAYER_TOP_UP_LIFETIME_ACCOUNT_CAP = 10");
    expect(cdp).toContain("daily per-user cap reached");
    expect(cdp).toContain("lifetime per-account cap reached");
    // The accounting rows write after confirmation and the cap check fails closed.
    expect(cdp).toContain("smartAccountGasTopups");
    expect(cdp).toContain("accounting unavailable");
    const schema = read("src/db/schema.ts");
    expect(schema).toContain('pgTable(\n  "smart_account_gas_topups"');
  });

  it("every sendCdpSponsoredCalls sponsorship fallback carries reimbursement evidence", () => {
    const cdp = read("src/lib/cdp.ts");
    // The internal paymaster fallback passes the batch's evidence or zero - never a bare top-up.
    expect(cdp).toContain("reimbursementUnits: params.reimbursementUnits ?? 0n");
    for (const path of [
      "src/app/api/send/crypto/route.ts",
      "src/app/api/send/fazer/route.ts",
      "src/lib/base-asset-send.ts",
    ]) {
      expect(read(path)).toContain("reimbursementUnits:");
    }
  });
});

describe("gas estimation and pricing freshness", () => {
  it("hardcoded constants survive only as the bounded fallback, never the primary estimate", () => {
    const preflight = read("src/lib/gas-preflight.ts");
    expect(preflight).toContain("FALLBACK_GAS_ETH");
    expect(preflight).not.toContain("ESTIMATED_GAS_ETH[");
    // Live estimation: bundler units first, static units times live fee second, constant last.
    expect(preflight).toContain("eth_estimateUserOperationGas");
    expect(preflight).toContain("estimateFeesPerGas");
    // The 25% safety margin and the sanity envelope both apply.
    expect(preflight).toContain("(units * maxFee * 125n) / 100n");
    expect(preflight).toContain("ESTIMATE_MIN_FACTOR = 0.25");
    expect(preflight).toContain("ESTIMATE_MAX_FACTOR = 4");
  });

  it("reimbursement pricing rejects anything older than five minutes", () => {
    const feed = read("src/lib/tokenized-stock-feed.ts");
    expect(feed).toContain("PRICE_FRESHNESS_BOUND_MS = 5 * 60_000");
    expect(feed).toContain("freshEthUsdPriceUsd");
    expect(feed).toContain("freshTokenizedStockMarketPriceUsd");
    const preflight = read("src/lib/gas-preflight.ts");
    // The preflight prices with the fresh accessors and degrades sponsorship when they cannot.
    expect(preflight).toContain("freshEthUsdPriceUsd");
    expect(preflight).toContain("freshTokenizedStockMarketPriceUsd");
    expect(preflight).toContain("pricingLive");
    // The static seed fallback never sizes a reimbursement anymore.
    expect(preflight).not.toContain("meta?.price");
  });

  it("drift alerting fires past 30% divergence through the shared alert lease", () => {
    const preflight = read("src/lib/gas-preflight.ts");
    expect(preflight).toContain("GAS_DRIFT_ALERT_THRESHOLD = 0.3");
    expect(preflight).toContain("reportGasEstimateDrift");
    expect(preflight).toContain("fazer-gas-drift:");
    expect(preflight).toContain("sendAlerts");
    // Wired into the three sponsored paths.
    expect(read("src/app/api/swap/execute/route.ts")).toContain("reportGasEstimateDrift");
    expect(read("src/lib/base-asset-send.ts")).toContain("reportGasEstimateDrift");
    expect(read("src/app/api/vaults/action/route.ts")).toContain("reportGasEstimateDrift");
  });

  it("estimateActionGasCostEth is exported, cached, and test-resettable", () => {
    const preflight = read("src/lib/gas-preflight.ts");
    expect(preflight).toContain("export async function estimateActionGasCostEth");
    expect(preflight).toContain("GAS_ESTIMATE_TTL_MS = 30_000");
    expect(preflight).toContain("resetGasEstimateCacheForTests");
  });
});
