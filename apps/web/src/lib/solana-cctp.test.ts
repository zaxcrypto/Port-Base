import { describe, expect, it } from "vitest";
import {
  computeBpsCeiling,
  deriveSolanaDepositForBurnAccounts,
  formatUsdcUnits,
  parseSolanaSimulationError,
  SolanaTxError,
  usdcStringToUnits,
} from "./solana-cctp";
import { sanitizeUserFacingTxError } from "./relayer-engine";

const SAMPLE_SOLANA_OWNER = "11111111111111111111111111111111";

describe("Solana USDC BigInt base-unit math", () => {
  it("converts exact decimal strings to micro-USDC without float drift", () => {
    expect(usdcStringToUnits("0")).toBe(0n);
    expect(usdcStringToUnits("1")).toBe(1_000_000n);
    expect(usdcStringToUnits("1031.442352")).toBe(1_031_442_352n);
    expect(usdcStringToUnits("229.539629")).toBe(229_539_629n);
    expect(usdcStringToUnits("129.3658")).toBe(129_365_800n);
    expect(usdcStringToUnits("0.000001")).toBe(1n);
    // Truncates beyond 6 decimals instead of rounding up above actual balance
    expect(usdcStringToUnits("12.3456789")).toBe(12_345_678n);
  });

  it("formats micro-USDC BigInt cleanly without scientific notation", () => {
    expect(formatUsdcUnits(0n)).toBe("0");
    expect(formatUsdcUnits(1n)).toBe("0.000001");
    expect(formatUsdcUnits(1_031_442_352n)).toBe("1031.442352");
    expect(formatUsdcUnits(229_539_629n)).toBe("229.539629");
    expect(formatUsdcUnits(10_000_000n)).toBe("10");
    expect(formatUsdcUnits(129_365_800n)).toBe("129.3658");
  });

  it("computes exact BigInt BPS ceiling fees including fractional bps (e.g. 0.25 bps Solana->Arc)", () => {
    expect(computeBpsCeiling(1_000_000n, 14)).toBe(1_400n);
    expect(computeBpsCeiling(100n, 1)).toBe(1n); // ceiling of 0.01 -> 1
    expect(computeBpsCeiling(1_000_000n, 0.25)).toBe(25n);
    expect(computeBpsCeiling(1_031_442_352n, 0.25)).toBe(25_787n);
    expect(computeBpsCeiling(1_000_000n, 1.3)).toBe(130n);
    expect(computeBpsCeiling(0n, 14)).toBe(0n);
    expect(computeBpsCeiling(1_000_000n, 0)).toBe(0n);
    expect(computeBpsCeiling(1_000_000n, Number.NaN)).toBe(0n);
  });
});

describe("parseSolanaSimulationError & sanitizeUserFacingTxError", () => {
  it("maps SPL insufficient funds (custom program error 0x1)", () => {
    const err = new Error(
      "Simulation failed. \nMessage: Transaction simulation failed: Error processing Instruction 2: custom program error: 0x1.\nLogs: [\"Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA invoke [1]\", \"Program log: Error: insufficient funds\"].",
    );
    const parsed = parseSolanaSimulationError(err);
    expect(parsed.code).toBe("InsufficientFunds");
    expect(parsed.userMessage).toBe("Insufficient USDC balance on Solana");
    expect(sanitizeUserFacingTxError(parsed, "Solana")).toBe(
      "Insufficient USDC balance on Solana",
    );
  });

  it("maps fee-payer SOL rent exhaustion cleanly", () => {
    const err = new Error(
      "Simulation failed. \nMessage: Transaction simulation failed: Transaction results in an account (1) with insufficient funds for rent.",
      { cause: "InsufficientFundsForRent" },
    );
    const parsed = parseSolanaSimulationError(err, [
      "Transfer: insufficient lamports 1200000, need 4500000",
    ]);
    expect(parsed.code).toBe("InsufficientSolForRent");
    expect(parsed.userMessage).toContain("low on SOL");
  });

  it("maps BlockhashNotFound cleanly", () => {
    const err = new Error("Simulation failed. \nMessage: Blockhash not found");
    const parsed = parseSolanaSimulationError(err);
    expect(parsed.code).toBe("BlockhashNotFound");
    expect(parsed.userMessage).toContain("blockhash expired");
  });

  it("maps 429 RPC rate limits cleanly", () => {
    const err = new Error("429 Too Many Requests: rate limit exceeded");
    const parsed = parseSolanaSimulationError(err);
    expect(parsed.code).toBe("RpcRateLimited");
    expect(parsed.userMessage).toContain("RPC is busy");
  });

  it("maps missing accounts and unsupported routes cleanly", () => {
    expect(
      parseSolanaSimulationError(new Error("AccountNotFound")).code,
    ).toBe("AccountNotFound");
    expect(
      parseSolanaSimulationError(
        new Error("remote_token_messenger account missing"),
      ).code,
    ).toBe("UnsupportedRoute");
  });

  it("never collapses an unknown SendTransactionError into bare 'Simulation failed.'", () => {
    const raw = new Error(
      "Simulation failed. \nMessage: Transaction simulation failed: Error processing Instruction 1: custom program error: 0x1775.",
    );
    const parsed = parseSolanaSimulationError(raw);
    expect(parsed.userMessage).not.toBe("Simulation failed.");
    expect(parsed.userMessage).toContain("0x1775");

    const sanitized = sanitizeUserFacingTxError(raw, "Solana");
    expect(sanitized).not.toBe("Simulation failed.");
    expect(sanitized).toContain("0x1775");
  });

  it("preserves SolanaTxError.userMessage inside sanitizeUserFacingTxError", () => {
    const err = new SolanaTxError(
      "InsufficientSolForRent",
      "Solana gas sponsor is temporarily low on SOL, please try again shortly",
    );
    expect(sanitizeUserFacingTxError(err, "Solana")).toBe(err.userMessage);
  });
});

describe("deriveSolanaDepositForBurnAccounts", () => {
  it("derives valid distinct CCTP V2 PDAs for Monad (domain 15) and all supported EVM chains", () => {
    const domains = {
      avalanche: 1,
      optimism: 2,
      arbitrum: 3,
      base: 6,
      polygon: 7,
      unichain: 10,
      monad: 15,
      arc: 26,
    };

    const remoteMessengers = new Set<string>();
    for (const domain of Object.values(domains)) {
      const acc = deriveSolanaDepositForBurnAccounts({
        ownerAddress: SAMPLE_SOLANA_OWNER,
        destinationDomain: domain,
      });
      expect(acc.remoteTokenMessenger.toBase58()).toBeTruthy();
      expect(acc.burnTokenAccount.toBase58()).toBeTruthy();
      expect(acc.senderAuthorityPda.toBase58()).toBeTruthy();
      expect(acc.localToken.toBase58()).toBeTruthy();
      remoteMessengers.add(acc.remoteTokenMessenger.toBase58());
    }
    expect(remoteMessengers.size).toBe(Object.keys(domains).length);

    // Pin known Monad Testnet (domain 15) remote_token_messenger PDA verified on Solana Devnet
    const monadAcc = deriveSolanaDepositForBurnAccounts({
      ownerAddress: SAMPLE_SOLANA_OWNER,
      destinationDomain: 15,
    });
    expect(monadAcc.remoteTokenMessenger.toBase58()).toBe(
      "7MvQa5MrhMkWETGQSC4kG5Vi4nKLMphtfNxAcZsUYJMB",
    );
  });
});
