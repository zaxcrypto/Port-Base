"use client";

import Image from "next/image";
import { useState, useSyncExternalStore } from "react";
import { DrawerPortal } from "@/components/drawer-shell";
import { FazerReceiptActions, FazerReceiptCard, FazerReceiptHeader } from "@/components/fazer-receipt";
import { WizardFooter } from "@/components/wizard-footer";
import { motion } from "motion/react";
import { X, ArrowRight } from "lucide-react";
import { useVaults } from "../vault-context";
import type { Vault } from "../types";
import { VaultProcessingState } from "./safe-logo";
import { LiveVaultDepositDrawer } from "./vault-deposit-drawer-live";

export interface VaultDepositDrawerProps {
  vault: Vault | null;
  isOpen: boolean;
  onClose: () => void;
}

type DepositStep = "input" | "review" | "executing" | "success";

const emptySubscribe = () => () => {};

function DemoVaultDepositDrawer({
  vault,
  isOpen,
  onClose,
}: VaultDepositDrawerProps) {
  const mounted = useSyncExternalStore(emptySubscribe, () => true, () => false);
  const [step, setStep] = useState<DepositStep>("input");
  const [amountStr, setAmountStr] = useState<string>("");
  const [executingStep, setExecutingStep] = useState<1 | 2>(1);
  const [demoTxRef, setDemoTxRef] = useState<string>("");
  const [settledTotalPosition, setSettledTotalPosition] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string>("");

  const [prevOpenKey, setPrevOpenKey] = useState<string>("");
  const currentOpenKey = isOpen ? `${vault?.id || ""}` : "";
  if (isOpen && prevOpenKey !== currentOpenKey) {
    setPrevOpenKey(currentOpenKey);
    setStep("input");
    setAmountStr("");
    setExecutingStep(1);
    setDemoTxRef("");
    setSettledTotalPosition(null);
    setErrorMsg("");
  }

  const { walletUsdcBalance, positions, deposit } = useVaults();

  if (!mounted || !vault) return null;

  const currentPos = positions.find((p) => p.vaultId === vault.id);
  const currentPosValue = currentPos ? currentPos.currentValueUsdc : 0;

  const parsedAmount = parseFloat(amountStr) || 0;
  const newProjectedPosition = currentPosValue + parsedAmount;

  const handleMaxClick = () => {
    setAmountStr(walletUsdcBalance.toString());
    setErrorMsg("");
  };

  const handleAmountChange = (val: string) => {
    // Only allow numbers and one decimal point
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
    if (parsedAmount > walletUsdcBalance) {
      setErrorMsg("Amount exceeds available mock USDC balance");
      return;
    }
    setErrorMsg("");
    setStep("review");
  };

  const handleConfirmDeposit = async () => {
    setStep("executing");
    setExecutingStep(2);

    try {
      const projectedTotal = currentPosValue + parsedAmount;
      const res = await deposit(vault.id, parsedAmount);
      setDemoTxRef(res.demoRef);
      setSettledTotalPosition(projectedTotal);
      setStep("success");
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Deposit failed";
      setErrorMsg(message);
      setStep("input");
    }
  };

  return (
    <DrawerPortal isOpen={isOpen} onClose={step === "executing" ? () => {} : onClose} zIndex="z-[110]">
      {/* Slide-up Bottom Sheet Drawer: connected flush to bottom */}
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label={`Deposit into ${vault.name}`}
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
                      ? "Review"
                      : step === "executing"
                        ? "Processing Deposit"
                        : "Deposit"}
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

            {/* Scrollable Content Body */}
            <div className={step === "success" ? "flex-1 min-h-0 overflow-y-auto px-6 pb-4 pt-2 thin-scrollbar" : "flex-1 min-h-0 overflow-y-auto px-6 py-4 thin-scrollbar"}>
              {/* STEP 1: AMOUNT INPUT */}
              {step === "input" ? (
                <div className="space-y-4">
                  {/* Available Balance & MAX */}
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-muted-foreground">Available to Deposit</span>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-foreground">
                        {walletUsdcBalance.toLocaleString(undefined, {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        })}{" "}
                        USDC
                      </span>
                      <button
                        type="button"
                        onClick={handleMaxClick}
                        className="px-2.5 py-0.5 rounded-full bg-white dark:bg-card text-foreground border border-border/80 shadow-2xs hover:bg-neutral-50 dark:hover:bg-white/10 font-bold text-[10.5px] transition-all active:scale-95 cursor-pointer"
                      >
                        MAX
                      </button>
                    </div>
                  </div>

                  {/* Input Box */}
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

                      {/* Token Asset Pill */}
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
                      ${parsedAmount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </p>
                  </div>

                  {errorMsg ? (
                    <p className="text-xs text-destructive font-medium px-1">{errorMsg}</p>
                  ) : null}

                  {/* Vault Summary Card */}
                  <div className="rounded-2xl bg-card border border-border/80 p-4 space-y-2.5 text-xs">
                    <div className="flex items-center justify-between pb-2 border-b border-border/40">
                      <div className="flex items-center gap-2">
                        <Image
                          src="/brand/usdc-token.svg"
                          alt="USDC"
                          width={24}
                          height={24}
                          className="size-6 rounded-full shrink-0"
                        />
                        <span className="font-bold text-foreground text-[14px]">{vault.name}</span>
                      </div>
                      <span className="text-success font-bold text-[13px]">
                        {vault.apy.toFixed(2)}% APY
                      </span>
                    </div>

                    <div className="flex items-center justify-between text-muted-foreground">
                      <span>Network</span>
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
                      <span>Your Existing Position</span>
                      <span className="font-medium text-foreground">
                        {currentPosValue.toFixed(2)} USDC
                      </span>
                    </div>

                    <div className="flex items-center justify-between text-muted-foreground">
                      <span>Curator</span>
                      <span className="font-medium text-foreground">{vault.curator.name}</span>
                    </div>
                  </div>
                </div>
              ) : null}

              {/* STEP 2: REVIEW */}
              {step === "review" ? (
                <div className="space-y-4">
                  <div className="rounded-2xl bg-card border border-border/80 p-5 space-y-3.5 text-xs">
                    <div className="flex items-center justify-between pb-3 border-b border-border/40">
                      <span className="font-bold text-[15px] text-foreground">{vault.name}</span>
                      <span className="px-2 py-0.5 rounded-full bg-success/10 text-success font-bold">
                        {vault.apy.toFixed(2)}% APY
                      </span>
                    </div>

                    <div>
                      <span className="text-muted-foreground">Deposit Amount</span>
                      <div className="flex items-baseline justify-between mt-1">
                        <span className="text-[24px] font-bold text-foreground">
                          {parsedAmount.toFixed(2)} <span className="text-sm font-semibold text-muted-foreground">USDC</span>
                        </span>
                        <span className="text-muted-foreground">${parsedAmount.toFixed(2)}</span>
                      </div>
                    </div>

                    <div className="pt-2 border-t fazer-hairline space-y-2">
                      <div className="flex items-center justify-between text-muted-foreground">
                        <span>Position Update</span>
                        <div className="flex items-center gap-1.5 font-semibold text-foreground">
                          <span>{currentPosValue.toFixed(2)}</span>
                          <ArrowRight className="size-3 text-muted-foreground" />
                          <span className="text-success">
                            {newProjectedPosition.toFixed(2)} USDC
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center justify-between text-muted-foreground">
                        <span>Estimated Shares Received</span>
                        <span className="font-medium text-foreground">
                          ~{(parsedAmount * 0.98).toFixed(2)} shares
                        </span>
                      </div>

                      <div className="flex items-center justify-between text-muted-foreground">
                        <span>Protocol Fee</span>
                        <span className="font-medium text-success">
                          0.00 USDC (Sponsored)
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              ) : null}

              {/* STEP 3: EXECUTING / SIMULATED PROGRESS */}
              {step === "executing" ? (
                <VaultProcessingState
                  assetSymbol="USDC"
                  assetIcon="/brand/usdc-token.svg"
                  title={executingStep === 1 ? "1. Allocating USDC to Vault..." : "2. Minting Vault Shares..."}
                  description={executingStep === 1 ? "Verifying allowance parameters" : "Updating your earning position"}
                  stepLabel={`Step ${executingStep} of 2 - Demo Simulation`}
                />
              ) : null}

              {/* STEP 4: SUCCESS CONFIRMATION */}
              {step === "success" ? (
                <FazerReceiptCard
                  showHeader={false}
                  title="Vault Deposit Confirmed"
                  subtitle={`Your USDC is now earning ${vault.apy.toFixed(2)}% APY`}
                  network={{ name: vault.network === "Base" ? "Base" : "Arc Network", icon: vault.network === "Base" ? "/brand/base.svg" : "/brand/arc.svg" }}
                  expandedRows={[
                    { label: "Vault", value: vault.name },
                    { label: "Amount Deposited", value: `${parsedAmount.toFixed(2)} USDC` },
                    { label: "New Total Position", value: `${(settledTotalPosition ?? currentPosValue).toFixed(2)} USDC` },
                    { label: "Timestamp", value: new Date().toLocaleString() },
                    { label: "Reference ID", value: demoTxRef, copyValue: demoTxRef, mono: true },
                  ]}
                  onDone={onClose}
                  hideActions
                />
              ) : null}
            </div>

            {/* Bottom Action Footer */}
            <WizardFooter hairline className="bg-card">
              {step === "success" ? (
                <FazerReceiptActions onDone={onClose} />
              ) : null}
              {step === "input" ? (
                <button
                  type="button"
                  disabled={parsedAmount <= 0 || parsedAmount > walletUsdcBalance}
                  onClick={handleProceedToReview}
                  className="h-11 w-full sm:w-auto sm:min-w-[160px] px-6 sm:px-8 rounded-full bg-theme-btn text-white text-[13.5px] sm:text-[14px] font-semibold tracking-tight shadow-none hover:brightness-110 active:scale-95 transition-all cursor-pointer flex items-center justify-center whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {parsedAmount <= 0
                    ? "Enter an amount"
                    : parsedAmount > walletUsdcBalance
                    ? "Insufficient Balance"
                    : "Review"}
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
                    onClick={handleConfirmDeposit}
                    className="h-11 flex-1 sm:flex-initial sm:min-w-[160px] px-5 sm:px-8 rounded-full bg-theme-btn text-white text-[13.5px] sm:text-[14px] font-semibold tracking-tight shadow-none hover:brightness-110 active:scale-95 transition-all cursor-pointer flex items-center justify-center whitespace-nowrap"
                  >
                    Confirm Deposit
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
export function VaultDepositDrawer(props: VaultDepositDrawerProps) {
  return props.vault?.network === "Base" ? <LiveVaultDepositDrawer {...props} /> : <DemoVaultDepositDrawer {...props} />;
}
