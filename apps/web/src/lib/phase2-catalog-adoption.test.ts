import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { registryEntries, registryEntryByContract, registryEntryBySymbol } from "@/lib/tokenized-stock-registry";
import { catalogEntryFor, catalogSeedShape, getTokenizedStockCatalogSync } from "@/lib/tokenized-stock-catalog-server";

/**
 * Phase 2 adoption pins: the surfaces that used to resolve through the 12 legacy seeds now run
 * on the full 246-asset live catalog. These tests lock the structural guarantees the routing
 * policy stands on, plus the exact source-level wiring for surfaces whose behavior is easiest
 * to verify by reading them.
 */

const webhookSrc = readFileSync(join(process.cwd(), "src/app/api/webhooks/cdp/route.ts"), "utf8");
const cryptoSendSrc = readFileSync(join(process.cwd(), "src/app/api/send/crypto/route.ts"), "utf8");
const fazerSendSrc = readFileSync(join(process.cwd(), "src/app/api/send/fazer/route.ts"), "utf8");
const baseAssetSendSrc = readFileSync(join(process.cwd(), "src/lib/base-asset-send.ts"), "utf8");

describe("catalog resolution covers the full live positive-supply set", () => {
  it("resolves secondary stocks by bare and canonical symbol with exact chain identity", () => {
    const shape = catalogSeedShape("RKT");
    expect(shape).not.toBeNull();
    expect(shape!.contractAddress.toLowerCase()).toBe("0xb200000000000000000000000d3176ee4af1102d");
    expect(shape!.decimals).toBe(8);
    expect(shape!.apiSymbol).toBe("RKTc");
    expect(catalogSeedShape("RKTc")!.symbol).toBe("RKT");
  });

  it("rejects the COIN placeholder and unknown symbols cleanly", () => {
    // COIN was a seed-era placeholder that never deployed - no catalog entry, no resolution.
    expect(catalogSeedShape("COIN")).toBeNull();
    expect(catalogSeedShape("COINc")).toBeNull();
    expect(catalogSeedShape("DEFINITELY_UNKNOWN")).toBeNull();
    expect(catalogEntryFor("SOL")).toBeNull();
  });

  it("marks primaries and secondaries correctly for the routing policy", () => {
    expect(catalogEntryFor("TSLA")?.defaultEnabled).toBe(true);
    expect(catalogEntryFor("RKT")?.defaultEnabled).toBe(false);
  });

  it("every registry contract is prefix-pinned so an impostor can never enter the set", () => {
    expect(registryEntries().length).toBeGreaterThan(200);
    for (const entry of registryEntries()) {
      expect(entry.contractAddress.toLowerCase().startsWith("0xb200000000000000000000")).toBe(true);
    }
  });
});

describe("the CDP webhook tracks every live B20 contract, not just seeds", () => {
  it("derives TRACKED_CONTRACTS from the stored catalog", () => {
    expect(webhookSrc).toContain("getTokenizedStockCatalogSync");
    expect(webhookSrc).not.toContain("TOKENIZED_STOCK_SEEDS");
  });

  it("a secondary stock contract resolves to its canonical ticker and decimals", () => {
    const entry = registryEntryByContract("0xb200000000000000000000000D3176ee4af1102d");
    expect(entry).not.toBeNull();
    expect(entry!.symbol).toBe("RKTc");
    expect(entry!.bareTicker).toBe("RKT");
    expect(entry!.decimals).toBe(8);
    // And the catalog itself carries the same contract, so the webhook set covers it.
    const covered = getTokenizedStockCatalogSync().some(
      (e) => e.contractAddress.toLowerCase() === "0xb200000000000000000000000d3176ee4af1102d",
    );
    expect(covered).toBe(true);
  });
});

describe("direct send rails enforce the locked policy at the boundary", () => {
  it("rejects escrow-only flags on raw 0x and Fazer-user direct sends before schema stripping", () => {
    for (const src of [cryptoSendSrc, fazerSendSrc]) {
      expect(src).toContain("claimPassword");
      expect(src).toContain("isPrivate");
      expect(src).toContain("replyClaim");
      expect(src).toContain("refundDays");
      expect(src).toContain("does not apply to direct sends");
    }
  });

  it("the direct engine resolves through the catalog and never blocks stocks from 0x targets", () => {
    expect(baseAssetSendSrc).toContain("catalogSeedShape");
    expect(baseAssetSendSrc).not.toContain("Tokenized stocks can only be sent to Fazer users");
    // Issuer pause enforcement is part of the direct rail.
    expect(baseAssetSendSrc).toContain("liveTransferPausedEntry");
  });

  it("registry symbol resolution covers user-facing forms", () => {
    expect(registryEntryBySymbol("rkt")?.symbol).toBe("RKTc");
    expect(registryEntryBySymbol("RKTc")?.bareTicker).toBe("RKT");
    expect(registryEntryBySymbol("TSLA")?.primary).toBe(true);
    expect(registryEntryBySymbol("RKT")?.primary).toBe(false);
  });
});
