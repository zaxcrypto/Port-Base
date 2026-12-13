import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Batch 2B commit 6: the Solana gateway mint recovers the relayer transaction fee, the
 * used-nonce PDA rent, and the recipient ATA creation rent in gasFeeUnits at burn time -
 * first-time ATAs are never subsidized - and Solana mints carry a $1 floor.
 */
function read(path: string): string {
  return readFileSync(resolve(process.cwd(), path), "utf8");
}

describe("solana gateway rent and fee recovery", () => {
  it("the mint-time quote is priced against the actual recipient", () => {
    const route = read("src/app/api/gateway/mint/route.ts");
    expect(route).toContain("recipientAddress: dstCfg.isSolana ? recipient : null");
    // The recipient resolves BEFORE the quote, so the rent measurement is the real one.
    const recipientResolution = route.indexOf("recipient = solWallet.address");
    const quoteCall = route.indexOf("getGatewayQuote({");
    expect(recipientResolution).toBeGreaterThan(-1);
    expect(quoteCall).toBeGreaterThan(recipientResolution);
  });

  it("getGatewayQuote forwards the recipient into the Solana gas estimate", () => {
    const gateway = read("src/lib/gateway.ts");
    expect(gateway).toContain("recipientAddress?: string | null");
    expect(gateway).toContain("recipientAddress: params.recipientAddress ?? null");
  });

  it("the estimator charges ATA rent only when the recipient token account is missing", () => {
    const oracle = read("src/lib/gas-oracle.ts");
    expect(oracle).toContain("needsRecipientAta = recipientAta !== null && ataInfo === null");
    // bridge_mint always carries the used-nonce PDA rent plus the base relayer fee; the ATA
    // rent rides on top exactly when creation is needed - never subsidized, never double-charged.
    expect(oracle).toContain("rentLamports = BigInt(usedNonceRent) + (needsRecipientAta ? BigInt(ataRent) : 0n)");
  });

  it("solana mints enforce the $1 floor with looser testnet constants", () => {
    const route = read("src/app/api/gateway/mint/route.ts");
    expect(route).toContain('networkMode === "testnet" ? 1_000n : 1_000_000n');
    expect(route).toContain("amountUnits < solanaMinimum");
    expect(route).toContain("cannot cover destination gas and rent");
    // The floor sits before any wallet resolution or gas work.
    const floor = route.indexOf("solanaMinimum");
    const quoteCall = route.indexOf("getGatewayQuote({");
    expect(floor).toBeLessThan(quoteCall);
  });

  it("the display quote resolves the user's own Solana wallet for honest pricing", () => {
    const route = read("src/app/api/gateway/quote/route.ts");
    expect(route).toContain("recipientAddress: solanaRecipient");
    expect(route).toContain("circleBlockchainForCctp(\"solana\", networkMode)");
  });
});
