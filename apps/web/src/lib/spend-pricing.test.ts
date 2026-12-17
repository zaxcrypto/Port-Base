import { describe, expect, it } from "vitest";
import { catalogEntryFor } from "@/lib/tokenized-stock-catalog-server";

/**
 * Envelope pricing pins (Phase 2): the spend envelope prices every live catalog asset, never
 * just the seeds, and the conservative direction is locked - unpriced assets over-count, never
 * under-count. Live price reads hit network caches, so these tests pin the structural inputs
 * the pricing ladder stands on rather than its numeric output.
 */

describe("spend envelope pricing inputs", () => {
  it("primaries carry issuer NAV for the 2x conservative ceiling", () => {
    const tsla = catalogEntryFor("TSLA");
    expect(tsla).not.toBeNull();
    expect(typeof tsla!.navPrice).toBe("number");
    expect(tsla!.navPrice).toBeGreaterThan(0);
  });

  it("secondary stocks resolve for pricing even when their NAV is null", () => {
    const rkt = catalogEntryFor("RKT");
    expect(rkt).not.toBeNull();
    // RKTc publishes no NAV: the pricing ladder falls to the venue price and only then to the
    // flat ceiling. What matters is that resolution never fails - a thrown PriceUnavailableError
    // here would make most of the catalog unsendable.
    expect(rkt!.contractAddress.toLowerCase().startsWith("0xb200000000000000000000")).toBe(true);
  });

  it("unknown symbols and the COIN placeholder stay unresolvable", () => {
    expect(catalogEntryFor("COIN")).toBeNull();
    expect(catalogEntryFor("NOT_A_TOKEN")).toBeNull();
  });
});
