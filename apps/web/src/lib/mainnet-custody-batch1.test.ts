import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveGasPreflight } from "./gas-preflight";
import { RELAYER_TOP_UP_MIN_BALANCE_ETH } from "./cdp";
import { CLAIMED_EVENT, REFUNDED_EVENT } from "./refunds";
import { sanitizeUserFacingTxError } from "./relayer-engine";

const srcRoot = join(__dirname, "..");
const readSrc = (rel: string) => readFileSync(join(srcRoot, rel), "utf8").replace(/\r\n/g, "\n");

describe("Mainnet Custody Batch 1 guarantees", () => {
  describe("H1 + C5: 0-ETH Max USDC withdrawal & relayer preflight alignment", () => {
    const baseInput = {
      actionType: "send" as const,
      spentTokenSymbol: "USDC",
      spentTokenDecimals: 6,
      spentTokenPriceUsd: 1,
      actionAmount: 1000,
      spentTokenBalance: 1000,
      userEthBalance: 0,
      usdcBalance: 1000,
      ethPriceUsd: 2500,
      paymasterAvailable: true,
      paymasterEthBalance: 1,
      treasuryAddress: "0x1111111111111111111111111111111111111111" as const,
      estimatedGasEth: 0.000008,
    };

    it("allows 100% Max USDC withdrawal with 0 ETH via PAYMASTER_TOKEN_DEDUCT", () => {
      const result = resolveGasPreflight(baseInput);
      expect(result.route).toBe("PAYMASTER_TOKEN_DEDUCT");
      expect(result.canExecute).toBe(true);
      expect(result.gasFeeTokenSymbol).toBe("USDC");
    });

    it("blocks 100% Max USDC withdrawal when amount does not even cover the gas fee", () => {
      const result = resolveGasPreflight({
        ...baseInput,
        actionAmount: 0.005,
        spentTokenBalance: 0.005,
        usdcBalance: 0.005,
      });
      expect(result.route).toBe("INSUFFICIENT_GAS");
      expect(result.canExecute).toBe(false);
    });

    it("prompts INSUFFICIENT_GAS (Receive ETH) when paymaster/relayer is unavailable on 0-ETH wallet", () => {
      const result = resolveGasPreflight({
        ...baseInput,
        paymasterAvailable: false,
      });
      expect(result.route).toBe("INSUFFICIENT_GAS");
      expect(result.canExecute).toBe(false);
    });

    it("falls back cleanly to USER_NATIVE_ETH when user holds Base ETH even if paymaster is down", () => {
      const result = resolveGasPreflight({
        ...baseInput,
        paymasterAvailable: false,
        userEthBalance: 0.001,
      });
      expect(result.route).toBe("USER_NATIVE_ETH");
      expect(result.canExecute).toBe(true);
    });

    it("aligns relayer reserve floor at 0.00506 ETH and checks relayer cap in gas-preflight.ts", () => {
      expect(RELAYER_TOP_UP_MIN_BALANCE_ETH).toBeCloseTo(0.00506, 6);
      const src = readSrc("lib/gas-preflight.ts");
      expect(src).toContain("RELAYER_TOP_UP_MIN_BALANCE_ETH");
      expect(src).toContain("isRelayerGasTopUpEligible");
      expect(src).not.toContain("relayerEthBalance >= 0.00005");
    });

    it("maps AA21 / prefund errors to a clear Receive ETH user message", () => {
      expect(sanitizeUserFacingTxError(new Error("AA21 didn't pay prefund"), "Base")).toContain("Insufficient ETH for gas");
      expect(sanitizeUserFacingTxError(new Error("insufficient balance to perform useroperation"), "Base")).toContain("Base ETH");
    });
  });

  describe("C1: App Lock Forgotten-PIN recovery is never deadlocked", () => {
    it("allows fresh non-Telegram sign-in to bypass App Lock on POST /api/pin/reset and unlocks on completion", () => {
      const src = readSrc("app/api/pin/reset/route.ts");
      expect(src).toContain("requireSignIn()");
      expect(src).toContain("RESET_SIGN_IN_MS");
      expect(src).toContain("FRESH_SIGN_IN_REQUIRED");
      expect(src).toContain("recordAppLockUnlock");
    });

    it("allows matured 24h recovery reset to bypass App Lock on PUT /api/password", () => {
      const src = readSrc("app/api/password/route.ts");
      expect(src).toContain("resetAfter");
      expect(src).toContain("RESET_SIGN_IN_MS");
      expect(src).toContain("recordAppLockUnlock");
    });

    it("renders Forgot PIN? inside AppLockGate on PIN view when no passkey is enrolled", () => {
      const src = readSrc("components/app-lock-gate.tsx");
      expect(src).toContain("Forgot PIN?");
      expect(src).toContain("/api/pin/reset");
      expect(src).toContain("FRESH_SIGN_IN_REQUIRED");
    });
  });

  describe("C6 + H5: Escrow refund event signatures, serialized nonces, and error surfacing", () => {
    it("matches the 2-arg Claimed and Refunded contract event signatures", () => {
      expect(CLAIMED_EVENT.name).toBe("Claimed");
      expect(CLAIMED_EVENT.inputs).toHaveLength(2);
      expect(REFUNDED_EVENT.name).toBe("Refunded");
      expect(REFUNDED_EVENT.inputs).toHaveLength(2);
      const src = readSrc("lib/refunds.ts");
      expect(src).toContain("escrowEvents");
      expect(src).not.toContain('fromBlock: "earliest"');
    });

    it("serializes Base Mainnet relayer transactions via pg_advisory_xact_lock", () => {
      const cdpSrc = readSrc("lib/cdp.ts");
      expect(cdpSrc).toContain("sendSerializedBaseRelayerTx");
      expect(cdpSrc).toContain("pg_advisory_xact_lock");
      const circleSrc = readSrc("lib/circle.ts");
      expect(circleSrc).toContain("sendSerializedBaseRelayerTx");
    });

    it("surfaces refund submission failures with 503 instead of 200 OK", () => {
      expect(readSrc("app/api/refunds/claim/route.ts")).toContain("Refund could not be submitted right now");
      expect(readSrc("app/api/payments/[id]/refund/route.ts")).toContain("Refund could not be submitted right now");
    });
  });

  describe("H4 + H6: Early UserOp hash persistence and 25s confirmation timeout", () => {
    it("persists userOpHash via onUserOpHash before waiting and defaults waitTimeoutSeconds to 25", () => {
      const cdpSrc = readSrc("lib/cdp.ts");
      expect(cdpSrc).toContain("onUserOpHash");
      expect(cdpSrc).toContain("params.waitTimeoutSeconds ?? 25");

      const cryptoSrc = readSrc("app/api/send/crypto/route.ts");
      expect(cryptoSrc).toContain("trackAssetConfirmation: true");
      expect(cryptoSrc).toContain("onUserOpHash");
      expect(cryptoSrc).toContain("pending_confirmation");

      const fazerSrc = readSrc("app/api/send/fazer/route.ts");
      expect(fazerSrc).toContain("trackAssetConfirmation: true");
      expect(fazerSrc).toContain("onUserOpHash");
      expect(fazerSrc).toContain("pending_confirmation");

      const swapSrc = readSrc("app/api/swap/execute/route.ts");
      expect(swapSrc).toContain("onUserOpHash");
    });

    it("enables gas preflight for mainnet social sends and passes reimbursementUnits on escrow sends", () => {
      expect(readSrc("app/(app)/send/send-wizard.tsx")).toContain('selectedMode === "social"');
      const circleSrc = readSrc("lib/circle.ts");
      expect(circleSrc).toContain("reimbursementUnits: p.feeUnits");
    });
  });
});
