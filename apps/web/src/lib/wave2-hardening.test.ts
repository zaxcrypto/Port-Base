import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/tokenized-stock-feed", () => ({
  getCachedEthUsdPrice: vi.fn(),
  // An empty feed keeps the pricing ladder deterministic: the stored snapshot NAV carries the
  // 2x ceiling instead of whatever the issuer happens to publish while the suite runs.
  coinbaseTokenizedStocks: vi.fn().mockResolvedValue([]),
  tokenizedStockMarketPriceUsd: vi.fn().mockResolvedValue(null),
}));

import { getCachedEthUsdPrice } from "@/lib/tokenized-stock-feed";
import { catalogEntryFor } from "@/lib/tokenized-stock-catalog-server";
import { envelopeUnitPriceUsd, PriceUnavailableError } from "./spend-pricing";
import { storedClaimFee } from "./fees";
import { assertSwapVenueAllowed, isAllowedSwapTarget, SwapVenueNotAllowedError } from "./swap-allowlist";

const mockedEthPrice = vi.mocked(getCachedEthUsdPrice);

describe("envelopeUnitPriceUsd (M-4 conservative pricing)", () => {
  it("fails closed when the ETH price read throws", async () => {
    mockedEthPrice.mockRejectedValueOnce(new Error("feed down"));
    await expect(envelopeUnitPriceUsd("ETH")).rejects.toBeInstanceOf(PriceUnavailableError);
  });
  it("fails closed on a non-positive ETH price", async () => {
    mockedEthPrice.mockResolvedValueOnce(0);
    await expect(envelopeUnitPriceUsd("ETH")).rejects.toBeInstanceOf(PriceUnavailableError);
  });
  it("returns the live ETH price when available", async () => {
    mockedEthPrice.mockResolvedValueOnce(3000);
    await expect(envelopeUnitPriceUsd("ETH")).resolves.toBe(3000);
  });
  it("uses the conservative 2x ceiling over the snapshot NAV when the feed has no live price", async () => {
    const price = await envelopeUnitPriceUsd("AMZN");
    const nav = catalogEntryFor("AMZN")?.navPrice;
    expect(typeof nav).toBe("number");
    expect(price).toBeCloseTo(Math.ceil(nav! * 2 * 1e6) / 1e6, 6);
  });
  it("never under-counts a NAV-less secondary stock (flat conservative ceiling)", async () => {
    // RKTc publishes no issuer NAV and the venue mock prices nothing: the envelope must land
    // on the flat per-unit ceiling rather than zero or a thrown error.
    const price = await envelopeUnitPriceUsd("RKT");
    expect(price).toBe(2000);
  });
  it("rejects symbols with no price source", async () => {
    await expect(envelopeUnitPriceUsd("NOPE")).rejects.toBeInstanceOf(PriceUnavailableError);
  });
});

describe("swap allowlist (M-1)", () => {
  it("accepts the LI.FI Diamond, 0x AllowanceHolder and Odos routers", () => {
    for (const addr of [
      "0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE",
      "0x0000000000001fF3684f28c67538d4D072C22734",
      "0x19cEeAd7105607Cd444F5ad10dd51356436095a1",
      "0x0D05a7D3448512B78fa8A9e46c4872C88C4a0D05",
    ]) {
      expect(isAllowedSwapTarget(addr)).toBe(true);
    }
  });
  it("rejects arbitrary targets and spenders", () => {
    expect(isAllowedSwapTarget("0x000000000000000000000000000000000000dead")).toBe(false);
    expect(() =>
      assertSwapVenueAllowed(
        { to: "0x000000000000000000000000000000000000dead", allowanceSpender: "0x0000000000001fF3684f28c67538d4D072C22734", value: 0n },
        "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        1_000_000n,
      ),
    ).toThrow(SwapVenueNotAllowedError);
  });
  it("bounds venue.value to zero for ERC-20 sells", () => {
    expect(() =>
      assertSwapVenueAllowed(
        { to: "0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae", allowanceSpender: "0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae", value: 5n },
        "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        1_000_000n,
      ),
    ).toThrow(SwapVenueNotAllowedError);
  });
  it("allows native ETH sells with bounded value and LI.FI or zeroAddress spender, rejects excess value or bad to", () => {
    expect(() =>
      assertSwapVenueAllowed(
        { to: "0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae", allowanceSpender: "0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae", value: 100n },
        "0x0000000000000000000000000000000000000000",
        100n,
      ),
    ).not.toThrow();
    expect(() =>
      assertSwapVenueAllowed(
        { to: "0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae", allowanceSpender: "0x0000000000000000000000000000000000000000", value: 100n },
        "0x0000000000000000000000000000000000000000",
        100n,
      ),
    ).not.toThrow();
    expect(() =>
      assertSwapVenueAllowed(
        { to: "0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae", allowanceSpender: "0x0000000000000000000000000000000000000000", value: 101n },
        "0x0000000000000000000000000000000000000000",
        100n,
      ),
    ).toThrow(SwapVenueNotAllowedError);
    expect(() =>
      assertSwapVenueAllowed(
        { to: "0x000000000000000000000000000000000000dead", allowanceSpender: "0x0000000000000000000000000000000000000000", value: 50n },
        "0x0000000000000000000000000000000000000000",
        100n,
      ),
    ).toThrow(SwapVenueNotAllowedError);
  });
});

describe("storedClaimFee (M-8)", () => {
  it("reports 0 for legacy rows with no stored claim fee", () => {
    expect(storedClaimFee({ amountUnits: 1_000_000n, feeUnits: 500n, claimFeeUnits: null })).toEqual({ claimFeeUnits: 0n, claimFeeBps: 0 });
  });
  it("derives bps from the stored units, not the env", () => {
    // 100 USDC deposited, base fee 0.50, claim fee 0.05 on the 99.5 net -> ~5 bps.
    const r = storedClaimFee({ amountUnits: 100_000_000n, feeUnits: 550_000n, claimFeeUnits: 50_000n });
    expect(r.claimFeeUnits).toBe(50_000n);
    expect(r.claimFeeBps).toBe(5);
  });
  it("reports 0 bps when the cap forced the claim fee out (stored 0)", () => {
    const r = storedClaimFee({ amountUnits: 1_000n, feeUnits: 10n, claimFeeUnits: 0n });
    expect(r.claimFeeBps).toBe(0);
  });
  it("handles the 1% cap boundary without NaN", () => {
    const r = storedClaimFee({ amountUnits: 10_000n, feeUnits: 200n, claimFeeUnits: 100n });
    expect(Number.isFinite(r.claimFeeBps)).toBe(true);
  });
});

describe("route hardening source pins (M-1/M-6/M-9)", () => {
  it("swap/execute requires approval and gates venues", async () => {
    const src = await import("node:fs").then((fs) => fs.readFileSync(new URL("../app/api/swap/execute/route.ts", import.meta.url), "utf8"));
    expect(src).toContain('requireApproval: true');
    expect(src).toContain('kind: "swap"');
    expect(src).toContain("assertSwapVenueAllowed(venue");
    expect(src).toContain("releaseSpend(");
    expect(src).toContain("passkeyAssertion: parsed.data.passkeyAssertion");
  });
  it("claim/check enforces the tighter limits and cached lookup", async () => {
    const src = await import("node:fs").then((fs) => fs.readFileSync(new URL("../app/api/claim/check/route.ts", import.meta.url), "utf8"));
    expect(src).toContain('`claim-check:${clientIp(request.headers)}`, 20');
    expect(src).toContain('"claim-check-global", 600');
    expect(src).toContain("cachedLookupAccount(platform, handle)");
    expect(src).toContain("networkMode: mode }");
  });
  it("evm/validate never falls back to the Arc testnet RPC in mainnet mode", async () => {
    const src = await import("node:fs").then((fs) => fs.readFileSync(new URL("../app/api/evm/validate/route.ts", import.meta.url), "utf8"));
    expect(src).not.toContain("https://rpc.testnet.arc.network");
    expect(src).toContain('"evm-validate-global", 600');
    expect(src).toContain('networkMode === "mainnet"');
  });
  it("pin reset rejects email OTP when a passkey is enrolled", async () => {
    const pinSrc = await import("node:fs").then((fs) => fs.readFileSync(new URL("./payment-pin.ts", import.meta.url), "utf8"));
    const routeSrc = await import("node:fs").then((fs) => fs.readFileSync(new URL("../app/api/pin/reset/route.ts", import.meta.url), "utf8"));
    expect(routeSrc).toContain('"PASSKEY_REQUIRED"');
    expect(pinSrc).toContain("userHasPasskey");
    expect(pinSrc).toContain("!p.passkeyAssertion && (await userHasPasskey(db, p.userId))");
  });
  it("the stored claim fee column exists in schema and migration", async () => {
    const schema = await import("node:fs").then((fs) => fs.readFileSync(new URL("../db/schema.ts", import.meta.url), "utf8"));
    const migration = await import("node:fs").then((fs) => fs.readFileSync(new URL("../../drizzle/0067_stored_claim_fee.sql", import.meta.url), "utf8"));
    expect(schema).toContain('claimFeeUnits: units("claim_fee_units")');
    expect(migration).toContain('"claim_fee_units" numeric(78, 0)');
  });
});
