import { describe, expect, it } from "vitest";
import {
  computeActionFeePolicy,
  nativeUnitsToUsdcUnits,
  signActionQuoteToken,
  verifyActionQuoteToken,
} from "./gas-oracle";
import { FAZER_MAINNET_SEND_FEE_BPS } from "./fees";
import { sanitizeUserFacingTxError } from "./relayer-engine";

describe("nativeUnitsToUsdcUnits", () => {
  it("converts Monad native wei at cheap spot prices with $0.001 minimum floor", () => {
    // 0.056756 MON at $0.01308 = $0.00074 -> floors at $0.001 (1,000 units)
    const monUnits = nativeUnitsToUsdcUnits({
      rawNativeUnits: 56_756_000_000_000_000n,
      nativeDecimals: 18,
      usdPrice: 0.01308,
      bufferPct: 20,
    });
    expect(monUnits).toBe(1_000n);
  });

  it("converts Solana CCTP burn rent (~0.00456 SOL) accurately to USDC units", () => {
    // 4,580,000 lamports at $70/SOL with 20% buffer = 0.005496 SOL * 70 = $0.38472 -> 384,720 units
    const solUnits = nativeUnitsToUsdcUnits({
      rawNativeUnits: 4_580_000n,
      nativeDecimals: 9,
      usdPrice: 70,
      bufferPct: 20,
    });
    expect(solUnits).toBe(384_720n);
  });
});

describe("computeActionFeePolicy", () => {
  it("sponsors pure Arc sends 100% free within the 50/day quota", () => {
    const q = computeActionFeePolicy({
      action: "send",
      sourceChain: "arc",
      inputAmountUnits: 10_000_000n,
      walletBalanceUnits: 10_000_000n,
      sourceGasUsdcUnits: 4_000n,
      arcFreeSlotAvailable: true,
    });
    expect(q.canExecute).toBe(true);
    expect(q.feeMode).toBe("sponsored");
    expect(q.arcSponsoredFree).toBe(true);
    expect(q.fazerTotalFeeUnits).toBe(0n);
    expect(q.walletDebitUnits).toBe(10_000_000n);
    expect(q.recipientReceiveUnits).toBe(10_000_000n);
  });

  it("charges exact Arc gas (0% Fazer fee) on tx #51+ dynamically", () => {
    // Wallet holds 10.00 USDC and sends 10.00 USDC on tx #51 -> deducts $0.004 Arc gas from 10.00 USDC
    const fullBal = computeActionFeePolicy({
      action: "send",
      sourceChain: "arc",
      inputAmountUnits: 10_000_000n,
      walletBalanceUnits: 10_000_000n,
      sourceGasUsdcUnits: 4_000n,
      arcFreeSlotAvailable: false,
    });
    expect(fullBal.canExecute).toBe(true);
    expect(fullBal.feeMode).toBe("deducted_from_amount");
    expect(fullBal.platformFeeUnits).toBe(0n);
    expect(fullBal.sourceGasFeeUnits).toBe(4_000n);
    expect(fullBal.walletDebitUnits).toBe(10_000_000n);
    expect(fullBal.recipientReceiveUnits).toBe(9_996_000n);

    // Wallet holds 20.00 USDC and sends 10.00 USDC on tx #51 -> adds $0.004 on top so recipient gets 10.00
    const extraBal = computeActionFeePolicy({
      action: "send",
      sourceChain: "arc",
      inputAmountUnits: 10_000_000n,
      walletBalanceUnits: 20_000_000n,
      sourceGasUsdcUnits: 4_000n,
      arcFreeSlotAvailable: false,
    });
    expect(extraBal.feeMode).toBe("added_on_top");
    expect(extraBal.walletDebitUnits).toBe(10_004_000n);
    expect(extraBal.recipientReceiveUnits).toBe(10_000_000n);
  });

  it("implements dynamic send fee mode on non-Arc chains (add on top vs deduct from amount)", () => {
    // User has 50 USDC on Base, sends 10 USDC: gas = $0.005 (5_000), 0.05% fee = $0.005 (5_000) -> adds $0.01 on top
    const addOnTop = computeActionFeePolicy({
      action: "send",
      sourceChain: "base",
      inputAmountUnits: 10_000_000n,
      walletBalanceUnits: 50_000_000n,
      sourceGasUsdcUnits: 5_000n,
      arcFreeSlotAvailable: true,
    });
    expect(addOnTop.canExecute).toBe(true);
    expect(addOnTop.feeMode).toBe("added_on_top");
    expect(addOnTop.walletDebitUnits).toBe(10_010_000n);
    expect(addOnTop.recipientReceiveUnits).toBe(10_000_000n);
    expect(addOnTop.fazerTotalFeeUnits).toBe(10_000n);

    // User has exact 10.00 USDC on Base, sends 10.00 USDC -> deducts $0.01 from 10.00 so 9.99 arrives
    const deductFromAmt = computeActionFeePolicy({
      action: "send",
      sourceChain: "base",
      inputAmountUnits: 10_000_000n,
      walletBalanceUnits: 10_000_000n,
      sourceGasUsdcUnits: 5_000n,
      arcFreeSlotAvailable: true,
    });
    expect(deductFromAmt.canExecute).toBe(true);
    expect(deductFromAmt.feeMode).toBe("deducted_from_amount");
    expect(deductFromAmt.walletDebitUnits).toBe(10_000_000n);
    expect(deductFromAmt.recipientReceiveUnits).toBe(9_990_000n);
  });

  it("recovers Monad source gas with 0% Fazer fee and $0 Arc dest gas on Monad -> Arc 40 USDC bridge", () => {
    const bridgeToArc = computeActionFeePolicy({
      action: "bridge",
      sourceChain: "monad",
      destChain: "arc",
      inputAmountUnits: 40_000_000n,
      walletBalanceUnits: 40_000_000n,
      sourceGasUsdcUnits: 2_000n, // $0.002 Monad burn gas
      destGasUsdcUnits: 5_000n, // ignored because dest is Arc (sponsored)
      circleNetworkFeeUnits: 1_300n, // Circle 0.325 bps fast fee into Arc
      arcFreeSlotAvailable: true,
    });
    expect(bridgeToArc.canExecute).toBe(true);
    expect(bridgeToArc.platformFeeUnits).toBe(0n);
    expect(bridgeToArc.destGasFeeUnits).toBe(0n);
    expect(bridgeToArc.sourceGasFeeUnits).toBe(2_000n);
    expect(bridgeToArc.fazerTotalFeeUnits).toBe(2_000n);
    expect(bridgeToArc.principalAfterFazerFeeUnits).toBe(39_998_000n);
    expect(bridgeToArc.recipientReceiveUnits).toBe(39_996_700n);
  });

  it("sponsors Arc source burn and charges Circle forward fee + 0.05% Fazer fee on Arc -> Base bridge", () => {
    const arcToBase = computeActionFeePolicy({
      action: "bridge",
      sourceChain: "arc",
      destChain: "base",
      inputAmountUnits: 100_000_000n,
      walletBalanceUnits: 100_000_000n,
      sourceGasUsdcUnits: 4_000n, // sponsored on Arc within 50/day
      circleNetworkFeeUnits: 53_000n, // ~$0.053 Circle forward fee
      arcFreeSlotAvailable: true,
    });
    expect(arcToBase.sourceGasFeeUnits).toBe(0n);
    expect(arcToBase.platformFeeUnits).toBe(50_000n); // 0.05% of $100 = $0.05
    expect(arcToBase.fazerTotalFeeUnits).toBe(50_000n);
    expect(arcToBase.recipientReceiveUnits).toBe(99_897_000n);
  });

  it("charges 0% Fazer fee on Gateway deposit (gas only) and 0.05% + dest gas on non-Arc Gateway mint", () => {
    const dep = computeActionFeePolicy({
      action: "gateway_deposit",
      sourceChain: "base",
      inputAmountUnits: 25_000_000n,
      walletBalanceUnits: 25_000_000n,
      sourceGasUsdcUnits: 8_000n,
      arcFreeSlotAvailable: true,
    });
    expect(dep.platformFeeUnits).toBe(0n);
    expect(dep.sourceGasFeeUnits).toBe(8_000n);
    expect(dep.recipientReceiveUnits).toBe(24_992_000n);

    const mint = computeActionFeePolicy({
      action: "gateway_mint",
      sourceChain: "base",
      destChain: "arbitrum",
      inputAmountUnits: 20_000_000n,
      walletBalanceUnits: 24_000_000n,
      sourceGasUsdcUnits: 0n,
      destGasUsdcUnits: 6_000n,
      arcFreeSlotAvailable: true,
    });
    expect(mint.platformFeeUnits).toBe(10_000n); // 0.05% of $20 = $0.01
    expect(mint.destGasFeeUnits).toBe(6_000n);
    expect(mint.fazerTotalFeeUnits).toBe(16_000n);
    expect(mint.recipientReceiveUnits).toBe(19_984_000n);
  });
});

describe("ActionQuoteToken HMAC signing & verification", () => {
  const secret = "test-quote-secret-32-characters-minimum!!";

  it("signs, verifies, and rejects expired or tampered quote tokens", () => {
    const now = 1_750_000_000_000;
    const token = signActionQuoteToken(
      {
        userId: "usr_1",
        networkMode: "mainnet",
        action: "bridge",
        sourceChain: "monad",
        destChain: "arc",
        inputAmountUnits: "40000000",
        walletDebitUnits: "40000000",
        recipientReceiveUnits: "39996700",
        fazerTotalFeeUnits: "2000",
        sourceGasFeeUnits: "2000",
        destGasFeeUnits: "0",
        platformFeeUnits: "0",
        feeMode: "deducted_from_amount",
      },
      { secret, now, ttlMs: 45_000 },
    );

    const valid = verifyActionQuoteToken(
      token,
      {
        userId: "usr_1",
        networkMode: "mainnet",
        action: "bridge",
        sourceChain: "monad",
        destChain: "arc",
        inputAmountUnits: 40_000_000n,
      },
      { secret, now: now + 10_000 },
    );
    expect(valid.ok).toBe(true);

    const expired = verifyActionQuoteToken(
      token,
      {
        userId: "usr_1",
        networkMode: "mainnet",
        action: "bridge",
        sourceChain: "monad",
        destChain: "arc",
        inputAmountUnits: 40_000_000n,
      },
      { secret, now: now + 46_000 },
    );
    expect(expired).toMatchObject({ ok: false, code: "QUOTE_EXPIRED" });

    const wrongAmount = verifyActionQuoteToken(
      token,
      {
        userId: "usr_1",
        networkMode: "mainnet",
        action: "bridge",
        sourceChain: "monad",
        destChain: "arc",
        inputAmountUnits: 50_000_000n,
      },
      { secret, now: now + 5_000 },
    );
    expect(wrongAmount).toMatchObject({ ok: false, code: "INVALID_QUOTE" });
  });

  it("round-trips bridge manual-claim and recipient anti-replay bindings inside the signed payload", () => {
    const now = 1_750_000_000_000;
    const token = signActionQuoteToken(
      {
        userId: "usr_1",
        networkMode: "testnet",
        action: "bridge",
        sourceChain: "base",
        destChain: "solana",
        inputAmountUnits: "1000000",
        walletDebitUnits: "1000000",
        recipientReceiveUnits: "990000",
        fazerTotalFeeUnits: "10000",
        sourceGasFeeUnits: "1000",
        destGasFeeUnits: "4000",
        platformFeeUnits: "5000",
        feeMode: "deducted_from_amount",
        manualClaim: true,
        recipient: "So1anaRecipient11111111111111111111111111",
      },
      { secret, now },
    );

    const verified = verifyActionQuoteToken(
      token,
      {
        userId: "usr_1",
        networkMode: "testnet",
        action: "bridge",
        sourceChain: "base",
        destChain: "solana",
        inputAmountUnits: 1_000_000n,
      },
      { secret, now: now + 1_000 },
    );
    expect(verified.ok).toBe(true);
    if (verified.ok) {
      expect(verified.payload.manualClaim).toBe(true);
      expect(verified.payload.recipient).toBe("So1anaRecipient11111111111111111111111111");
    }
  });

  it("rejects a quote when verification happens in the opposite network mode", () => {
    const now = 1_750_000_000_000;
    const basePayload = {
      userId: "usr_1",
      action: "send" as const,
      sourceChain: "arc" as const,
      destChain: "arc" as const,
      inputAmountUnits: "1000000",
      walletDebitUnits: "1000000",
      recipientReceiveUnits: "1000000",
      fazerTotalFeeUnits: "0",
      sourceGasFeeUnits: "0",
      destGasFeeUnits: "0",
      platformFeeUnits: "0",
      feeMode: "sponsored" as const,
    };
    const token = signActionQuoteToken(
      { ...basePayload, networkMode: "testnet" },
      { secret, now },
    );

    const wrongMode = verifyActionQuoteToken(
      token,
      {
        userId: "usr_1",
        networkMode: "mainnet",
        action: "send",
        sourceChain: "arc",
        destChain: "arc",
        inputAmountUnits: 1_000_000n,
      },
      { secret, now: now + 1_000 },
    );
    expect(wrongMode).toMatchObject({ ok: false, code: "INVALID_QUOTE" });

    const rightMode = verifyActionQuoteToken(
      token,
      {
        userId: "usr_1",
        networkMode: "testnet",
        action: "send",
        sourceChain: "arc",
        destChain: "arc",
        inputAmountUnits: 1_000_000n,
      },
      { secret, now: now + 1_000 },
    );
    expect(rightMode.ok).toBe(true);
  });
});

describe("sanitizeUserFacingTxError", () => {
  it("maps ERC20 transfer amount exceeds balance and strips Viem Request Arguments & relayer addresses", () => {
    const rawViemErr = new Error(
      "Execution reverted with reason: ERC20: transfer amount exceeds balance.\n\nRequest Arguments:\n  chain:  Monad Testnet (id: 10143)\n  from:   0xe2ED006Dbb1726e0f577733F65d30a94D34bDD77",
    );
    expect(sanitizeUserFacingTxError(rawViemErr, "Monad")).toBe("Insufficient USDC balance on Monad");

    const otherViemErr = new Error(
      "Transaction execution reverted.\nRequest Arguments:\n  from: 0xe2ED006Dbb1726e0f577733F65d30a94D34bDD77\nVersion: viem@2.57.4",
    );
    const cleaned = sanitizeUserFacingTxError(otherViemErr, "Base");
    expect(cleaned).not.toContain("0xe2ED");
    expect(cleaned).not.toContain("Request Arguments");
  });
});

describe("computeActionFeePolicy: Fazer send fee by network", () => {
  const base = { inputAmountUnits: 50_000n, walletBalanceUnits: 450_000n, sourceGasUsdcUnits: 0n, arcFreeSlotAvailable: true } as const;

  it("charges FAZER_MAINNET_SEND_FEE_BPS on Base mainnet escrow_send and send, added on top", () => {
    for (const action of ["escrow_send", "send"] as const) {
      const q = computeActionFeePolicy({ ...base, action, sourceChain: "base", networkMode: "mainnet" });
      expect(q.platformFeeBps).toBe(Number(FAZER_MAINNET_SEND_FEE_BPS));
      expect(q.platformFeeUnits).toBe(25n);
      expect(q.feeMode).toBe("added_on_top");
      expect(q.walletDebitUnits).toBe(q.recipientReceiveUnits + q.fazerTotalFeeUnits);
      expect(q.walletDebitUnits).toBe(50_025n);
      expect(q.canExecute).toBe(true);
    }
  });

  it("keeps Arc and testnet chains at 0 bps", () => {
    for (const [chain, mode] of [["arc", "testnet"], ["arc", "mainnet"], ["base", "testnet"]] as const) {
      for (const action of ["escrow_send", "send"] as const) {
        const q = computeActionFeePolicy({ ...base, action, sourceChain: chain, networkMode: mode });
        expect(q.platformFeeBps).toBe(0);
        expect(q.platformFeeUnits).toBe(0n);
      }
    }
  });

  it("deducts exactly on a full-balance send and a dust amount still reports the rate", () => {
    const full = computeActionFeePolicy({ ...base, action: "escrow_send", sourceChain: "base", networkMode: "mainnet", walletBalanceUnits: 50_000n });
    expect(full.feeMode).toBe("deducted_from_amount");
    expect(full.walletDebitUnits).toBe(50_000n);
    expect(full.recipientReceiveUnits + full.fazerTotalFeeUnits).toBe(full.walletDebitUnits);
    const dust = computeActionFeePolicy({ ...base, action: "escrow_send", sourceChain: "base", networkMode: "mainnet", inputAmountUnits: 1_000n });
    expect(dust.platformFeeBps).toBe(5);
    expect(dust.platformFeeUnits).toBe(0n);
    expect(dust.feeMode).toBe("added_on_top");
  });

  it("identity holds for many amounts with gas recovery and both fee modes", () => {
    for (let amount = 1_000n; amount <= 5_000_000n; amount += 123_457n) {
      for (const balance of [amount, amount + 4_000n, amount * 3n]) {
        const q = computeActionFeePolicy({ action: "send", sourceChain: "base", networkMode: "mainnet", inputAmountUnits: amount, walletBalanceUnits: balance, sourceGasUsdcUnits: 2_592n, arcFreeSlotAvailable: true });
        if (!q.canExecute) continue;
        expect(q.walletDebitUnits).toBe(q.recipientReceiveUnits + q.sourceGasFeeUnits + q.platformFeeUnits);
        expect(q.walletDebitUnits).toBeLessThanOrEqual(balance);
      }
    }
  });
});
