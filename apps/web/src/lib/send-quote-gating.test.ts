import { beforeEach, describe, expect, it, vi } from "vitest";

const checkRelayerHealth = vi.hoisted(() => vi.fn());
const balances = vi.hoisted(() => ({ usdcUnits: 450_000n }));

vi.mock("@/db/client", () => ({ db: () => ({}) }));
vi.mock("./arc-quota", () => ({
  getArcDailyQuota: async () => ({ used: 0, limit: 50, remaining: 50, isFreeAvailable: true }),
}));
vi.mock("./bridge-policy", () => ({
  getBridgePolicySnapshot: async () => ({ settings: { gasBufferPct: 20 } }),
  resolveBridgeTreasuryAddress: () => null,
}));
vi.mock("./cctp", () => ({
  cctpChainsForMode: () => ({
    base: { shortName: "Base", isSolana: false, gaslessRouter: "0x0000000000000000000000000000000000000001", usdcAddress: "0x0000000000000000000000000000000000000002" },
    arc: { shortName: "Arc", isSolana: false, gaslessRouter: null, usdcAddress: "0x0000000000000000000000000000000000000002" },
  }),
  getBridgeRelayerAccount: () => null,
  readChainBalances: async () => balances,
}));
vi.mock("./gas-oracle", async () => ({
  ...(await vi.importActual<typeof import("./gas-oracle")>("./gas-oracle")),
  estimateEvmActionGas: async () => ({ usdcFeeUnits: 2_592n, totalBufferedWei: 1n }),
  estimateSolanaActionGas: async () => ({ usdcFeeUnits: 0n, totalBufferedLamports: 0n, needsRecipientAta: false }),
  signActionQuoteToken: () => "tok",
}));
vi.mock("./relayer-engine", () => ({ checkRelayerHealth }));

import { evaluateSendQuote, SENDING_UNAVAILABLE_MESSAGE } from "./send-quote";

const base = { userId: "u", senderAddress: "0x00000000000000000000000000000000000000aa", inputAmountUnits: 50_000n };

describe("evaluateSendQuote relayer gating and Fazer fee", () => {
  beforeEach(() => {
    checkRelayerHealth.mockReset();
    checkRelayerHealth.mockResolvedValue({ healthy: false, reason: "EVM relayer wallet is not configured", balanceWei: 0n });
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("social on Base mainnet ignores the relayer and quotes 5 bps with an exact identity", async () => {
    const q = await evaluateSendQuote({ ...base, mode: "social", chain: "base", networkMode: "mainnet" });
    expect(checkRelayerHealth).not.toHaveBeenCalled();
    expect(q.canExecute).toBe(true);
    expect(q.platformFeeBps).toBe(5);
    expect(q.platformFeeUnits).toBe("25");
    expect(q.sourceGasFeeUnits).toBe("0");
    expect(q.totalFeeUnits).toBe("25");
    expect(q.walletDebitUnits).toBe("50025");
    expect(BigInt(q.walletDebitUnits)).toBe(BigInt(q.recipientReceiveUnits) + BigInt(q.sourceGasFeeUnits) + BigInt(q.platformFeeUnits));
    expect(q.blockMessage).toBeUndefined();
  });

  it("social on Arc testnet stays free and unblocked", async () => {
    const q = await evaluateSendQuote({ ...base, mode: "social", chain: "arc", networkMode: "testnet" });
    expect(checkRelayerHealth).not.toHaveBeenCalled();
    expect(q.canExecute).toBe(true);
    expect(q.platformFeeBps).toBe(0);
    expect(q.totalFeeUnits).toBe("0");
  });

  it("crypto and fazer sends on Base mainnet never consult the relayer or a router (CDP paymaster path)", async () => {
    for (const mode of ["crypto", "fazer"] as const) {
      checkRelayerHealth.mockClear();
      const q = await evaluateSendQuote({ ...base, mode, chain: "base", networkMode: "mainnet" });
      expect(checkRelayerHealth).not.toHaveBeenCalled();
      expect(q.canExecute).toBe(true);
      expect(q.blockCode).toBeUndefined();
      expect(q.blockMessage).toBeUndefined();
    }
  });

  it("crypto and fazer sends on testnet still need the relayer, with a clean user-facing message", async () => {
    for (const mode of ["crypto", "fazer"] as const) {
      checkRelayerHealth.mockClear();
      const q = await evaluateSendQuote({ ...base, mode, chain: "base", networkMode: "testnet" });
      expect(checkRelayerHealth).toHaveBeenCalled();
      expect(q.canExecute).toBe(false);
      expect(q.blockCode).toBe("SPONSOR_UNAVAILABLE");
      expect(q.blockMessage).toBe(SENDING_UNAVAILABLE_MESSAGE);
      expect(q.blockMessage).not.toMatch(/relayer|EVM|wallet/i);
    }
  });

  it("crypto on Base mainnet charges the 5 bps fee plus recovered gas", async () => {
    const q = await evaluateSendQuote({ ...base, mode: "crypto", chain: "base", networkMode: "mainnet" });
    expect(q.platformFeeUnits).toBe("25");
    expect(q.sourceGasFeeUnits).toBe("2592");
    expect(BigInt(q.walletDebitUnits)).toBe(50_000n + 2_592n + 25n);
  });
});
