import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import {
  bridgeRouterCallArgs,
  bridgeUsesForwarding,
  CCTP_TESTNET_CHAINS,
  cctpForwardHookData,
  cctpForwardSolanaAtaHookData,
  forwardMaxFeeUnits,
  pickForwardFeeTier,
  resolveBridgeRouter,
  routerFeeWithinCap,
  type CctpV2ForwardFeeTier,
} from "./cctp";
import { decideBridgePolicy } from "./bridge-policy";

describe("bridgeUsesForwarding", () => {
  it("forwards EVM sources to non-Arc destinations", () => {
    expect(bridgeUsesForwarding("base", "optimism")).toBe(true);
    expect(bridgeUsesForwarding("arc", "base")).toBe(true);
    expect(bridgeUsesForwarding("arc", "solana")).toBe(true);
  });

  it("does not forward to Arc destinations (sponsored relayer auto-mint)", () => {
    expect(bridgeUsesForwarding("base", "arc")).toBe(false);
    expect(bridgeUsesForwarding("optimism", "arc")).toBe(false);
  });

  it("does not forward Solana sources in this phase", () => {
    expect(bridgeUsesForwarding("solana", "base")).toBe(false);
    expect(bridgeUsesForwarding("solana", "arc")).toBe(false);
  });
});

describe("cctpForwardHookData", () => {
  it("is the byte-exact static tag + version 0 + length 0", () => {
    expect(cctpForwardHookData()).toBe(
      "0x636374702d666f72776172640000000000000000000000000000000000000000",
    );
    expect(cctpForwardHookData().length).toBe(66); // 0x + 32 bytes
  });
});

describe("cctpForwardSolanaAtaHookData", () => {
  it("is 65 bytes: tag(24) + version(4) + length 33(4) + 0x01 + pubkey(32)", () => {
    const owner = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
    const hook = cctpForwardSolanaAtaHookData(owner);
    expect(hook.length).toBe(2 + 65 * 2);
    expect(hook.startsWith("0x636374702d666f7277617264")).toBe(true);
    // version 0 then length 33 big-endian
    expect(hook.slice(2 + 24 * 2, 2 + 28 * 2)).toBe("00000000");
    expect(hook.slice(2 + 28 * 2, 2 + 32 * 2)).toBe("00000021");
    expect(hook.slice(2 + 32 * 2, 2 + 33 * 2)).toBe("01");
    const pubkeyHex = Array.from(new PublicKey(owner).toBytes(), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
    expect(hook.slice(2 + 33 * 2)).toBe(pubkeyHex);
  });
});

describe("forwardMaxFeeUnits", () => {
  const tier = (minimumFeeBps: number, med: bigint): CctpV2ForwardFeeTier => ({
    finalityThreshold: 2000,
    minimumFeeBps,
    forwardFee: { low: med, med, high: med },
  });

  it("adds forwardFee.med to the protocol fee", () => {
    // 1 bps of 1,000,000 = 100 + med
    expect(forwardMaxFeeUnits(1_000_000n, tier(1, 52_818n))).toBe(52_918n);
  });

  it("handles fractional bps exactly (1.3 bps)", () => {
    // 1.3bps of 10,000,000 = 1300 exactly
    expect(forwardMaxFeeUnits(10_000_000n, tier(1.3, 104_273n))).toBe(104_273n + 1_300n);
  });

  it("rounds the protocol fee up", () => {
    // 1.3bps of 1,000,001 = 130.00013 → 131 units (ceil)
    expect(forwardMaxFeeUnits(1_000_001n, tier(1.3, 0n))).toBe(131n);
    // 1.3bps of 7,700 = 1.0009997 → 2 units
    expect(forwardMaxFeeUnits(7_700n, tier(1.3, 0n))).toBe(2n);
    // 1.3bps of 769,230 = 99.9999 → 100 units
    expect(forwardMaxFeeUnits(769_230n, tier(1.3, 0n))).toBe(100n);
  });

  it("zero minimumFee means maxFee = forwardFee.med", () => {
    expect(forwardMaxFeeUnits(999n, tier(0, 52764n))).toBe(52764n);
  });
});

describe("pickForwardFeeTier", () => {
  const t = (th: number): CctpV2ForwardFeeTier => ({
    finalityThreshold: th,
    minimumFeeBps: 0,
    forwardFee: { low: 1n, med: BigInt(th), high: 2n },
  });

  it("selects the fast tier when requested and present", () => {
    expect(pickForwardFeeTier([t(1000), t(2000)], true)?.finalityThreshold).toBe(1000);
  });
  it("selects standard when fast not requested", () => {
    expect(pickForwardFeeTier([t(1000), t(2000)], false)?.finalityThreshold).toBe(2000);
  });
  it("falls back to standard when fast tier absent", () => {
    expect(pickForwardFeeTier([t(2000)], true)?.finalityThreshold).toBe(2000);
  });
});

describe("routerFeeWithinCap", () => {
  it("matches the contract cap: fee <= amount*feeBps/10_000 + flatFeeCap", () => {
    // 10 USDC at 5bps + 1 USDC cap → cap = 5_000 + 1_000_000 = 1_005_000
    expect(routerFeeWithinCap(10_000_000n, 1_005_000n, 5n, 1_000_000n)).toBe(true);
    expect(routerFeeWithinCap(10_000_000n, 1_005_001n, 5n, 1_000_000n)).toBe(false);
    expect(routerFeeWithinCap(10_000_000n, 0n, 5n, 1_000_000n)).toBe(true);
  });
});

describe("bridgeRouterCallArgs", () => {
  const base = {
    amountUnits: 9_995_000n,
    feeUnits: 5_000n,
    destinationDomain: 6,
    mintRecipientBytes32: `0x${"ab".repeat(32)}` as const,
    maxFeeUnits: 52_818n,
    minFinalityThreshold: 2000,
  };

  it("orders args and defaults hookData to 0x", () => {
    expect(bridgeRouterCallArgs(base)).toEqual([
      "9995000",
      "5000",
      "6",
      `0x${"ab".repeat(32)}`,
      "52818",
      "2000",
      "0x",
    ]);
  });

  it("passes the forward hook through unchanged", () => {
    const hook = cctpForwardHookData();
    expect(bridgeRouterCallArgs({ ...base, hookData: hook })[6]).toBe(hook);
  });
});

describe("resolveBridgeRouter", () => {
  const live = { paused: false, feeBps: 5n, flatFeeCap: 1_000_000n };

  it("returns the router when live and the fee fits the cap", async () => {
    const r = await resolveBridgeRouter("base", 10_000_000n, 5_000n, "testnet", async () => live);
    expect(r).toBe(CCTP_TESTNET_CHAINS.base.bridgeRouter);
  });

  it("falls back on a paused router", async () => {
    expect(
      await resolveBridgeRouter("base", 10_000_000n, 5_000n, "testnet", async () => ({ ...live, paused: true })),
    ).toBeNull();
  });

  it("falls back when the fee is over the on-chain cap", async () => {
    expect(
      await resolveBridgeRouter(
        "base",
        10_000_000n,
        1_005_001n, // cap is 5_000 + 1_000_000
        "testnet",
        async () => live,
      ),
    ).toBeNull();
  });

  it("falls back on an RPC error (null config)", async () => {
    expect(await resolveBridgeRouter("base", 10_000_000n, 5_000n, "testnet", async () => null)).toBeNull();
  });

  it("falls back on chains without a router (solana)", async () => {
    expect(await resolveBridgeRouter("solana", 10_000_000n, 0n, "testnet", async () => live)).toBeNull();
  });
});

describe("bridgeRouter deployments", () => {
  it("is set on every EVM testnet and never on Solana", () => {
    for (const cfg of Object.values(CCTP_TESTNET_CHAINS)) {
      if (cfg.isSolana) {
        expect(cfg.bridgeRouter).toBeUndefined();
      } else {
        expect(cfg.bridgeRouter).toMatch(/^0x[0-9a-fA-F]{40}$/);
      }
    }
  });
});

describe("decideBridgePolicy, forwarded", () => {
  const base = {
    bridgeDisabled: false,
    autoMintDisabled: false,
    destShortName: "Base",
    isFreeSponsoredRoute: true,
    forwarded: true,
    amountUnits: 1n, // below min, must NOT trip on forwarded routes
    userDailyAutoMints: 999,
    todaySpentCents: 999_999,
    estimatedCents: 999_999,
    relayerHasGas: false,
    solanaAtaMissing: true,
    settings: { bridgeEnabled: true, minAutoMintUsdcUnits: 1_000_000n, maxDailyUserAutoMints: 1 },
    destRule: { maxSingleMintCents: 1, dailyCapCents: 1 },
  };

  it("skips every sponsorship rule for forwarded routes", () => {
    const d = decideBridgePolicy(base);
    expect(d.forceReason).toBeNull();
    expect(d.refuse).toBe(false);
  });

  it("still respects a global bridge pause", () => {
    const d = decideBridgePolicy({ ...base, bridgeDisabled: true });
    expect(d.forceReason).toBe("policy_disabled");
  });

  it("does not force manual claim when auto-mint is disabled", () => {
    const d = decideBridgePolicy({ ...base, autoMintDisabled: true });
    expect(d.forceReason).toBeNull();
  });
});
