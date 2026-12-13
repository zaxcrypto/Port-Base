import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FazerReceiptCard } from "@/components/fazer-receipt";
import { txUrl } from "./explorer";
import { fazerFeeDisplay, intentFeeLabels } from "./fee-display";

const SRC = join(__dirname, "..");
const read = (path: string) => readFileSync(join(SRC, path), "utf8");

/**
 * Base Mainnet receipt audit: no Base surface may ever print "Arc", scan.arc links, or
 * "Free · Sponsored", while Arc Testnet keeps its sponsored-free wording exactly.
 */
describe("FazerReceiptCard fee defaults follow the network", () => {
  it("never shows Free · Sponsored on a Base receipt", () => {
    const html = renderToStaticMarkup(
      createElement(FazerReceiptCard, {
        title: "Successfully Sent",
        network: { name: "Base", icon: "/brand/base.svg" },
      }),
    );
    expect(html).not.toContain("Free · Sponsored");
    expect(html).toContain("Base network gas");
    expect(html).toContain("0.00 USDC");
  });

  it("keeps Free · Sponsored on an Arc receipt", () => {
    const html = renderToStaticMarkup(
      createElement(FazerReceiptCard, {
        title: "Successfully Sent",
        network: { name: "Arc Network", icon: "/brand/arc.svg" },
      }),
    );
    expect(html).toContain("Free · Sponsored");
  });
});

describe("intentFeeLabels", () => {
  const intent = { asset: "USDC", quotedFeeUnits: "25", quotedSponsored: false };

  it("mainnet: metered Base gas label plus the exact platform fee", () => {
    expect(intentFeeLabels(intent, "mainnet", 6)).toEqual({
      network: "Base network gas",
      fazer: "0.000025 USDC (0.05%)",
    });
  });

  it("testnet: sponsorship wording preserved", () => {
    expect(intentFeeLabels({ ...intent, quotedFeeUnits: "0", quotedSponsored: true }, "testnet", 6)).toEqual({
      network: "Free · Sponsored",
      fazer: "Free · Sponsored",
    });
  });
});

describe("txUrl", () => {
  const hash = "0xdeadbeef";

  it("resolves Base mainnet hashes to basescan", () => {
    expect(txUrl(hash, "base", "mainnet")).toBe(`https://basescan.org/tx/${hash}`);
    expect(txUrl(hash, undefined, "mainnet")).toBe(`https://basescan.org/tx/${hash}`);
  });

  it("resolves Arc testnet hashes to the Arc explorer", () => {
    expect(txUrl(hash, "arc", "testnet")).toBe(`https://testnet.arcscan.app/tx/${hash}`);
  });
});

describe("claim status route resolves the home chain from the payment's networkMode", () => {
  const src = read("app/api/claim/status/[id]/route.ts");

  it("never defaults a mainnet claim to arc", () => {
    expect(src).toContain("primaryChainIdForMode(row.networkMode)");
    expect(src).not.toContain('row.claimChain ?? "arc"');
    expect(src).toContain('rawChain === "arc" ? "base" : rawChain');
    expect(src).toContain("networkMode: row.networkMode");
  });
});

describe("source guards: no mainnet surface can print Arc or sponsored-free fees", () => {
  it("claim link API names the mainnet network Base", () => {
    const src = read("app/api/claim/link/[token]/route.ts");
    expect(src).toContain('"Base"');
    expect(src).not.toContain('? "Arc Testnet" : "Arc"');
  });

  it("verify-intent receipt shows Base with the Base icon on mainnet", () => {
    const src = read("app/verify/[intentId]/verify-intent-view.tsx");
    expect(src).toContain('"Base"');
    expect(src).toContain('"/brand/base.svg"');
    // Mainnet branch may no longer fall back to the Arc icon.
    expect(src).not.toMatch(/testnet" \? "Arc Testnet" : "Arc"/);
    expect(src).not.toMatch(/networkMode === "testnet"[^}]*"Arc"[^}]*arc-network\.svg/s);
  });

  it("mainnet fee surfaces never print Free · Sponsored", () => {
    for (const path of [
      "app/api/gas/preflight/route.ts",
      "components/swap-view.tsx",
      "features/vaults/components/vault-deposit-drawer-live.tsx",
      "features/vaults/components/vault-withdraw-drawer-live.tsx",
      "features/vaults/components/vault-borrow-drawer.tsx",
      "features/vaults/components/vault-repay-drawer.tsx",
    ]) {
      expect(read(path), path).not.toContain("Free · Sponsored");
    }
  });

  it("claim-flow normalizes the mainnet home chain and passes explicit fees", () => {
    const src = read("app/claim/claim-flow.tsx");
    expect(src).toContain('rawChain === "arc") ? "base"');
    expect(src).toContain('networkFee ?? (feeMode === "testnet" ? "Free · Sponsored" : "Base network gas")');
    expect(src).not.toMatch(/feeMode === "testnet" \? "Free · Sponsored" : "0\.00 USDC"/);
    expect(src).toContain("networkMode={effectiveMode}");
    expect(src).toContain("paymentNetworkMode={queuedSnapshot?.networkMode ?? payment.networkMode}");
  });
});

describe("send responses carry platformFeeBps and sourceGasFeeUnits so the receipt renders the 0.05% fee", () => {
  it("base asset sends return both fields on live and replayed receipts", () => {
    const src = read("lib/base-asset-send.ts");
    expect(src).toContain("platformFeeBps: fee.platformFeeBps");
    expect(src).toContain("sourceGasFeeUnits: fee.sourceGasFeeUnits");
    expect(src).toContain('Number(fazerSendFeeBps(params.networkMode, "base"))');
    expect(src).toContain('preflight.route === "PAYMASTER_TOKEN_DEDUCT"');
  });

  it("the fazer and crypto send routes return both fields on success and replay", () => {
    for (const path of ["app/api/send/fazer/route.ts", "app/api/send/crypto/route.ts"]) {
      const src = read(path);
      expect(src, path).toContain("platformFeeBps: quote.platformFeeBps");
      expect(src, path).toContain("sourceGasFeeUnits: quote.sourceGasFeeUnits");
      // Idempotency replay has no quote in scope: bps is re-derived, gas units come off the row.
      expect(src, path).toContain("Number(fazerSendFeeBps(networkMode, chain))");
      expect(src, path).toContain("gasFeeUnits.toString()");
    }
  });

  it("send-wizard binds the response fields with the quote as fallback and never fakes a charged gas unit", () => {
    const src = read("app/(app)/send/send-wizard.tsx");
    expect(src).toContain("platformFeeBps: json.platformFeeBps ?? sendQuote?.platformFeeBps");
    expect(src).toContain("sourceGasFeeUnits: json.sourceGasFeeUnits ?? sendQuote?.sourceGasFeeUnits");
    // An absent gas field means free gas, not a phantom 1-unit charge rendering "0.00 USDC".
    expect(src).not.toContain('sourceGasFeeUnits ?? "1"');
  });

  it("fazerFeeDisplay renders the 0.05% fee for a metered mainnet send", () => {
    const fee = fazerFeeDisplay({ platformFeeBps: 5, platformFeeUsdc: "0.00003329", feeMode: "added_on_top" }, "CRCL");
    expect(fee.free).toBe(false);
    expect(fee.text).toContain("0.05%");
  });
});
