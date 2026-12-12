import { describe, expect, it } from "vitest";
import {
  attestationLikelyExpired,
  isAttestationExpiredError,
} from "./cctp";
import {
  computeBridgeFeeBreakdown,
  decideBridgePolicy,
  mintRetryDelayMs,
  unreservedRelayerGasForRow,
} from "./bridge-policy";

const baseSettings = {
  bridgeEnabled: true,
  minAutoMintUsdcUnits: 1_000_000n, // 1 USDC
  maxDailyUserAutoMints: 100,
};
const baseRule = { maxSingleMintCents: 50, dailyCapCents: 500 };
const baseInput = {
  bridgeDisabled: false,
  autoMintDisabled: false,
  destShortName: "Arc",
  isFreeSponsoredRoute: true,
  amountUnits: 5_000_000n,
  userDailyAutoMints: 0,
  todaySpentCents: 0,
  estimatedCents: 10,
  relayerHasGas: true,
  solanaAtaMissing: false,
  settings: baseSettings,
  destRule: baseRule,
};

describe("decideBridgePolicy", () => {
  it("allows a sponsored mint when nothing trips", () => {
    const d = decideBridgePolicy(baseInput);
    expect(d.forceReason).toBeNull();
    expect(d.refuse).toBe(false);
  });

  it("refuses a sponsored route below the admin minimum", () => {
    const d = decideBridgePolicy({ ...baseInput, amountUnits: 500_000n });
    expect(d.forceReason).toBe("below_minimum");
    expect(d.refuse).toBe(true);
    expect(d.policyMessage).toBe("Minimum bridge amount is 1 USDC");
  });

  it("does not apply the minimum to paid-gas routes", () => {
    const d = decideBridgePolicy({
      ...baseInput,
      isFreeSponsoredRoute: false,
      amountUnits: 500_000n,
    });
    expect(d.forceReason).toBeNull();
  });

  it("forces manual when the estimated mint cost exceeds the per-mint cap", () => {
    const d = decideBridgePolicy({ ...baseInput, estimatedCents: 51 });
    expect(d.forceReason).toBe("high_gas_fee");
    expect(d.refuse).toBe(false);
  });

  it("forces manual when the estimate would breach the daily chain cap", () => {
    const d = decideBridgePolicy({ ...baseInput, todaySpentCents: 495, estimatedCents: 10 });
    expect(d.forceReason).toBe("daily_cap_reached");
  });

  it("allows exactly the daily cap boundary", () => {
    const d = decideBridgePolicy({ ...baseInput, todaySpentCents: 490, estimatedCents: 10 });
    expect(d.forceReason).toBeNull();
  });

  it("forces manual when relayer gas is short", () => {
    const d = decideBridgePolicy({ ...baseInput, relayerHasGas: false });
    expect(d.forceReason).toBe("relayer_low_gas");
  });

  it("forces manual at the per-user free-mint limit", () => {
    const d = decideBridgePolicy({ ...baseInput, userDailyAutoMints: 100 });
    expect(d.forceReason).toBe("user_limit_reached");
  });

  it("keeps the relayer check on paid-gas routes too", () => {
    const d = decideBridgePolicy({ ...baseInput, isFreeSponsoredRoute: false, relayerHasGas: false });
    expect(d.forceReason).toBe("relayer_low_gas");
  });

  it("requires manual for first-time Solana ATA rent", () => {
    const d = decideBridgePolicy({ ...baseInput, solanaAtaMissing: true });
    expect(d.forceReason).toBe("solana_ata_rent");
  });

  it("reports bridge pause first", () => {
    const d = decideBridgePolicy({ ...baseInput, bridgeDisabled: true });
    expect(d.forceReason).toBe("policy_disabled");
  });
});

describe("computeBridgeFeeBreakdown integer USDC math", () => {
  const settings = {
    bridgeEnabled: true,
    autoMintEnabled: true,
    minAutoMintUsdcUnits: 1_000_000n,
    maxDailyUserAutoMints: 100,
    sponsorSolanaAtaRent: true,
    gasBufferPct: 20,
    treasuryEvmAddress: "0x0000000000000000000000000000000000000001",
    treasurySolanaAddress: null,
  };
  const rule = {
    chainId: "base" as const,
    enabled: true,
    autoMintEnabled: true,
    maxSingleMintCents: 5_000,
    dailyCapCents: 50_000,
    minRelayerReserveCents: 1_000,
    platformFeeBps: 5,
    recoverGasFee: true,
  };

  it("rounds destination gas recovery up and never rounds a non-zero estimate to zero", () => {
    const quote = computeBridgeFeeBreakdown({
      destChainId: "base",
      sourceChainId: "arc",
      sourceGasFeeUnits: 0n,
      estimatedFeeUsd: 0.000001,
      amountUnits: 1_000_000n,
      isManualClaim: false,
      settings,
      destRule: rule,
      networkMode: "testnet",
    });

    expect(BigInt(quote.destGasFeeUnits ?? "0")).toBeGreaterThan(0n);
    expect(BigInt(quote.destGasFeeUnits ?? "0")).toBe(2n);

    const tiny = computeBridgeFeeBreakdown({
      destChainId: "base",
      sourceChainId: "arc",
      sourceGasFeeUnits: 0n,
      estimatedFeeUsd: 0,
      amountUnits: 1n,
      isManualClaim: true,
      settings,
      destRule: rule,
      networkMode: "testnet",
    });
    expect(BigInt(tiny.platformFeeUnits)).toBe(1n);
  });

  it("keeps wallet debit, burn amount, fast-transfer ceiling, and recipient receive exactly reconciled", () => {
    const amountUnits = 10_000_000n;
    const quote = computeBridgeFeeBreakdown({
      destChainId: "base",
      sourceChainId: "arc",
      sourceGasFeeUnits: 1_000n,
      estimatedFeeUsd: 0.01,
      amountUnits,
      isManualClaim: false,
      fastTransferSupported: true,
      fastTransferRequested: true,
      fastFeeBps: 1,
      settings,
      destRule: rule,
      networkMode: "testnet",
    });

    const sourceGas = BigInt(quote.sourceGasFeeUnits ?? "0");
    const destGas = BigInt(quote.destGasFeeUnits ?? "0");
    const platform = BigInt(quote.platformFeeUnits);
    const total = BigInt(quote.totalFeeUnits);
    const fast = BigInt(quote.fastFeeUnits);
    const receive = BigInt(quote.netReceiveUnits);

    expect(destGas).toBe(12_000n);
    expect(platform).toBe(5_000n);
    expect(total).toBe(sourceGas + destGas + platform);
    expect(fast).toBe(999n);
    expect(receive).toBe(amountUnits - total - fast);
  });
});

describe("unreservedRelayerGasForRow", () => {
  it("subtracts other rows' reservations without double-counting the row being minted", () => {
    expect(unreservedRelayerGasForRow({ relayerWei: 100n, reservedWei: 100n, rowReservedWei: 60n })).toBe(60n);
    expect(unreservedRelayerGasForRow({ relayerWei: 90n, reservedWei: 100n, rowReservedWei: 60n })).toBe(50n);
    expect(unreservedRelayerGasForRow({ relayerWei: 30n, reservedWei: 100n, rowReservedWei: 60n })).toBe(0n);
  });
});

describe("mintRetryDelayMs", () => {
  it("grows exponentially and caps at 60 minutes", () => {
    expect(mintRetryDelayMs(1)).toBe(2 * 60_000);
    expect(mintRetryDelayMs(3)).toBe(8 * 60_000);
    expect(mintRetryDelayMs(10)).toBe(60 * 60_000);
    expect(mintRetryDelayMs(0)).toBe(60_000);
  });
});

describe("attestation expiry", () => {
  it("flags burns older than 23h", () => {
    const now = new Date("2025-01-02T00:00:00Z");
    expect(attestationLikelyExpired(new Date("2025-01-01T00:30:00Z"), now)).toBe(true);
    expect(attestationLikelyExpired(new Date("2025-01-01T02:00:00Z"), now)).toBe(false);
  });

  it("recognizes expiry-related mint errors", () => {
    expect(isAttestationExpiredError("attestation expired for nonce 123")).toBe(true);
    expect(isAttestationExpiredError("Attestation is invalid")).toBe(true);
    expect(isAttestationExpiredError("nonce already used")).toBe(false);
    expect(isAttestationExpiredError("insufficient funds")).toBe(false);
  });
});
