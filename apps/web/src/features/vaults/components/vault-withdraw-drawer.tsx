"use client";

import Image from "next/image";
import { useState, useSyncExternalStore } from "react";
import { DrawerPortal } from "@/components/drawer-shell";
import { FazerReceiptActions, FazerReceiptCard, FazerReceiptHeader } from "@/components/fazer-receipt";
import { WizardFooter } from "@/components/wizard-footer";
import { motion } from "motion/react";
import { X, ArrowRight, AlertTriangle } from "lucide-react";
import { useVaults } from "../vault-context";
import type { Vault, UserVaultPosition } from "../types";
import { VaultProcessingState } from "./safe-logo";
import { LiveVaultWithdrawDrawer } from "./vault-withdraw-drawer-live";

export interface VaultWithdrawDrawerProps {
  vault: Vault | null;
  position: UserVaultPosition | null;
  isOpen: boolean;
  onClose: () => void;
}

type WithdrawStep = "input" | "review" | "executing" | "success";

const emptySubscribe = () => () => {};

function DemoVaultWithdrawDrawer({
  vault,
  position,
  isOpen,
  onClose,
}: VaultWithdrawDrawerProps) {
  const mounted = useSyncExternalStore(emptySubscribe, () => true, () => false);
  const [step, setStep] = useState<WithdrawStep>("input");
  const [amountStr, setAmountStr] = useState<string>("");
  const [isFullWithdraw, setIsFullWithdraw] = useState(false);
  const [demoTxRef, setDemoTxRef] = useState<string>("");
  const [settledRemainingPosition, setSettledRemainingPosition] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string>("");

  const [prevOpenKey, setPrevOpenKey] = useState<string>("");
  const currentOpenKey = isOpen ? `${vault?.id || ""}` : "";
  if (isOpen && prevOpenKey !== currentOpenKey) {
    setPrevOpenKey(currentOpenKey);
    setStep("input");
    setAmountStr("");
    setIsFullWithdraw(false);
    setDemoTxRef("");
    setSettledRemainingPosition(null);
    setErrorMsg("");
  }

  const { withdraw } = useVaults();

  if (!mounted || !vault || !position) return null;

  const currentPosValue = position.currentValueUsdc;
  const parsedAmount = isFullWithdraw ? currentPosValue : parseFloat(amountStr) || 0;
  const remainingPosition = Math.max(0, currentPosValue - parsedAmount);

  const handleMaxClick = () => {
    setIsFullWithdraw(true);
    setAmountStr(currentPosValue.toString());
    setErrorMsg("");
  };

  const handleAmountChange = (val: string) => {
    setIsFullWithdraw(false);
    if (/^\d*\.?\d*$/.test(val)) {
      setAmountStr(val);
      setErrorMsg("");
    }
  };

  const handleProceedToReview = () => {
    if (parsedAmount <= 0) {
      setErrorMsg("Please enter a valid amount");
      return;
    }
    if (parsedAmount > currentPosValue) {
      setErrorMsg("Amount exceeds your current position value");
      return;
    }
    setErrorMsg("");
    setStep("review");
  };

  const handleConfirmWithdraw = async () => {
    setStep("executing");

    try {
      const projectedRemaining = Math.max(0, currentPosValue - parsedAmount);
      const res = await withdraw(vault.id, parsedAmount, isFullWithdraw);
      setDemoTxRef(res.demoRef);
      setSettledRemainingPosition(projectedRemaining);
      setStep("success");
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Withdrawal failed";
      setErrorMsg(message);
      setStep("input");
    }
  };

  return (
    <DrawerPortal isOpen={isOpen} onClose={step === "executing" ? () => {} : onClose} zIndex="z-[110]">
      {/* Slide-up Bottom Sheet Drawer */}
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label={`Withdraw from ${vault.name}`}
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
        className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col max-h-[88dvh] transform-gpu"
      >
            {/* Top native drag pill */}
            <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />

            {/* Header */}
            <div className={step === "success" ? "flex items-center justify-between px-6 pt-3 pb-1 shrink-0" : "flex items-center justify-between px-6 pt-3 pb-3 border-b border-border/40 shrink-0"}>
              {step === "success" ? (
                <FazerReceiptHeader onClose={onClose} />
              ) : (
                <>
                  <h2 className="text-[19px] font-bold tracking-tight text-foreground">
                    {step === "review"
                      ? "Review Withdrawal"
                      : step === "executing"
                        ? "Processing Withdrawal"
                        : "Withdraw"}
                  </h2>

                  {step !== "executing" ? (
                    <button
                      type="button"
                      onClick={onClose}
                      className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                      aria-label="Close"
                    >
                      <X className="size-4" />
                    </button>
                  ) : null}
                </>
              )}
            </div>

            {/* Content Body */}
            <div className={step === "success" ? "flex-1 min-h-0 overflow-y-auto px-6 pb-4 pt-2 thin-scrollbar" : "flex-1 min-h-0 overflow-y-auto px-6 py-4 thin-scrollbar"}>
              {/* STEP 1: INPUT */}
              {step === "input" ? (
                <div className="space-y-4">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-muted-foreground">Current Position</span>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-foreground">
                        {currentPosValue.toFixed(2)} USDC
                      </span>
                      <button
                        type="button"
                        onClick={handleMaxClick}
                        className="px-2.5 py-0.5 rounded-full bg-white dark:bg-card text-foreground border border-border/80 shadow-2xs hover:bg-neutral-50 dark:hover:bg-white/10 font-bold text-[10.5px] transition-all active:scale-95 cursor-pointer"
                      >
                        WITHDRAW ALL
                      </button>
                    </div>
                  </div>

                  <div className="rounded-2xl bg-muted/50 border border-border/80 p-4 focus-within:ring-2 focus-within:ring-primary/20 transition-all">
                    <div className="flex items-center justify-between gap-3">
                      <input
                        type="text"
                        inputMode="decimal"
                        value={amountStr}
                        onChange={(e) => handleAmountChange(e.target.value)}
                        placeholder="0.00"
                        className="w-full bg-transparent text-[32px] sm:text-[36px] font-bold text-foreground placeholder:text-muted-foreground/40 focus:outline-none"
                        autoFocus
                      />

                      <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-card border border-border/80 shadow-2xs shrink-0 select-none">
                        <Image
                          src="/brand/usdc-token.svg"
                          alt="USDC"
                          width={20}
                          height={20}
                          className="size-5 rounded-full shrink-0"
                        />
                        <span className="text-xs font-bold text-foreground">USDC</span>
                      </div>
                    </div>

                    <p className="text-xs text-muted-foreground mt-1">
                      ${parsedAmount.toFixed(2)} USDC
                    </p>
                  </div>

                  {errorMsg ? (
                    <p className="text-xs text-destructive font-medium px-1">{errorMsg}</p>
                  ) : null}

                  {/* Summary Card */}
                  <div className="rounded-2xl bg-card border border-border/80 p-4 space-y-2.5 text-xs">
                    <div className="flex items-center justify-between pb-2 border-b border-border/40">
                      <span className="font-bold text-foreground text-[14px]">{vault.name}</span>
                      <div className="flex items-center gap-1.5 font-medium text-foreground">
                        <Image
                          src={vault.network === "Base" ? "/brand/base.svg" : "/brand/arc-network.svg"}
                          alt={vault.network}
                          width={14}
                          height={14}
                          className="size-3.5 rounded-full"
                        />
                        <span>{vault.network}</span>
                      </div>
                    </div>

                    <div className="flex items-center justify-between text-muted-foreground">
                      <span>Available Vault Liquidity</span>
                      <span className="font-medium text-foreground">
                        {(vault.liquidity / 1_000_000).toFixed(2)}M USDC
                      </span>
                    </div>

                    <div className="flex items-center justify-between text-muted-foreground">
                      <span>Remaining Position</span>
                      <span className="font-semibold text-foreground">
                        {remainingPosition.toFixed(2)} USDC
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 p-3 rounded-xl bg-muted/40 border border-border/60 text-[11.5px] text-muted-foreground">
                    <AlertTriangle className="size-4 text-muted-foreground shrink-0" />
                    <span>Instant withdrawal is available while vault liquidity permits.</span>
                  </div>
                </div>
              ) : null}

              {/* STEP 2: REVIEW */}
              {step === "review" ? (
                <div className="space-y-4">
                  <div className="rounded-2xl bg-card border border-border/80 p-5 space-y-3.5 text-xs">
                    <div className="flex items-center justify-between pb-3 border-b border-border/40">
                      <span className="font-bold text-[15px] text-foreground">{vault.name}</span>
                      <span className="text-muted-foreground font-medium">Morpho Blue</span>
                    </div>

                    <div>
                      <span className="text-muted-foreground">Withdrawal Amount</span>
                      <div className="flex items-baseline justify-between mt-1">
                        <span className="text-[24px] font-bold text-foreground">
                          {parsedAmount.toFixed(2)} <span className="text-sm font-semibold text-muted-foreground">USDC</span>
                        </span>
                        <span className="text-muted-foreground">${parsedAmount.toFixed(2)}</span>
                      </div>
                    </div>

                    <div className="pt-2 border-t fazer-hairline space-y-2">
                      <div className="flex items-center justify-between text-muted-foreground">
                        <span>Position After Withdrawal</span>
                        <div className="flex items-center gap-1.5 font-semibold text-foreground">
                          <span>{currentPosValue.toFixed(2)}</span>
                          <ArrowRight className="size-3 text-muted-foreground" />
                          <span className="text-foreground">{remainingPosition.toFixed(2)} USDC</span>
                        </div>
                      </div>

                      <div className="flex items-center justify-between text-muted-foreground">
                        <span>Withdrawal Fee</span>
                        <span className="font-medium text-success">
                          0.00 USDC (Zero Fee)
                        </span>
                      </div>

                      <div className="flex items-center justify-between text-muted-foreground">
                        <span>Destination</span>
                        <span className="font-medium text-foreground">Fazer Wallet (Arc)</span>
                      </div>
                    </div>
                  </div>
                </div>
              ) : null}

              {/* STEP 3: EXECUTING */}
              {step === "executing" ? (
                <VaultProcessingState
                  assetSymbol="USDC"
                  assetIcon="/brand/usdc-token.svg"
                  direction="out-of-protocol"
                  title="Withdrawing USDC from Morpho..."
                  description={`Redeeming vault shares and crediting ${parsedAmount.toFixed(2)} USDC to your wallet.`}
                />
              ) : null}

              {/* STEP 4: SUCCESS */}
              {step === "success" ? (
                <FazerReceiptCard
                  showHeader={false}
                  title="Withdrawal Confirmed"
                  subtitle={`${parsedAmount.toFixed(2)} USDC has been returned to your wallet`}
                  network={{ name: vault.network === "Base" ? "Base" : "Arc Network", icon: vault.network === "Base" ? "/brand/base.svg" : "/brand/arc.svg" }}
                  expandedRows={[
                    { label: "Vault", value: vault.name },
                    { label: "Redeemed Amount", value: `${parsedAmount.toFixed(2)} USDC` },
                    { label: "Remaining Position", value: `${(settledRemainingPosition ?? currentPosValue).toFixed(2)} USDC` },
                    { label: "Timestamp", value: new Date().toLocaleString() },
                    { label: "Reference ID", value: demoTxRef, copyValue: demoTxRef, mono: true },
                  ]}
                  onDone={onClose}
                  hideActions
                />
              ) : null}
            </div>

            {/* Action Footer */}
            <WizardFooter hairline className="bg-card">
              {step === "success" ? (
                <FazerReceiptActions onDone={onClose} />
              ) : null}
              {step === "input" ? (
                <button
                  type="button"
                  disabled={parsedAmount <= 0 || parsedAmount > currentPosValue}
                  onClick={handleProceedToReview}
                  className="h-11 w-full sm:w-auto sm:min-w-[160px] px-6 sm:px-8 rounded-full bg-theme-btn text-white text-[13.5px] sm:text-[14px] font-semibold tracking-tight shadow-none hover:brightness-110 active:scale-95 transition-all cursor-pointer flex items-center justify-center whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {parsedAmount <= 0
                    ? "Enter an amount"
                    : parsedAmount > currentPosValue
                    ? "Exceeds Position"
                    : "Review Withdrawal"}
                </button>
              ) : step === "review" ? (
                <div className="flex items-center gap-2.5 w-full sm:w-auto">
                  <button
                    type="button"
                    onClick={() => setStep("input")}
                    className="h-11 px-5 sm:px-6 rounded-full bg-muted/80 text-foreground text-[13.5px] sm:text-[14px] font-semibold hover:bg-muted transition-all cursor-pointer whitespace-nowrap shrink-0"
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    onClick={handleConfirmWithdraw}
                    className="h-11 flex-1 sm:flex-initial sm:min-w-[160px] px-5 sm:px-8 rounded-full bg-theme-btn text-white text-[13.5px] sm:text-[14px] font-semibold tracking-tight shadow-none hover:brightness-110 active:scale-95 transition-all cursor-pointer flex items-center justify-center whitespace-nowrap"
                  >
                    Confirm Withdrawal
                  </button>
                </div>
              ) : null}
            </WizardFooter>
          </motion.div>
    </DrawerPortal>
  );
}


/**
 * Live Base Morpho vaults run the real on-chain flow (deterministic gas pre-flight, BaseScan
 * receipt); testnet demo vaults keep the local simulation. Selected per vault so a mainnet
 * deposit can never render demo copy or simulated progress.
 */
export function VaultWithdrawDrawer(props: VaultWithdrawDrawerProps) {
  return props.vault?.network === "Base" ? <LiveVaultWithdrawDrawer {...props} /> : <DemoVaultWithdrawDrawer {...props} />;
}
