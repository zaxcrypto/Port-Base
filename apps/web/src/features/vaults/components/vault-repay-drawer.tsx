"use client";

import { BaseSubmission, useBaseSubmission } from "@/components/base-submission";
import Image from "next/image";
import { useState, useSyncExternalStore } from "react";
import { DrawerPortal } from "@/components/drawer-shell";
import { toast } from "@/components/dynamic-island-toast";
import { ReceiveDrawer } from "@/components/receive-drawer";
import { FazerReceiptActions, FazerReceiptCard, FazerReceiptHeader } from "@/components/fazer-receipt";
import { WizardFooter } from "@/components/wizard-footer";
import { motion } from "motion/react";
import { X } from "lucide-react";
import { useVaults } from "../vault-context";
import { notifyAssetActivityChanged } from "@/lib/asset-activity-refresh";
import { formatStockAmount } from "@/lib/tokenized-stocks";
import { useOnAnotherSite } from "@/lib/on-another-site";
import { useInPlainView } from "@/lib/use-in-plain-view";
import { useGasPreflight } from "@/lib/use-gas-preflight";
import { VaultProcessingState } from "./safe-logo";
import type { UserBorrowPosition } from "../types";

export interface VaultRepayDrawerProps {
  position: UserBorrowPosition | null;
  isOpen: boolean;
  onClose: () => void;
}

type RepayStep = "input" | "executing" | "success";

const emptySubscribe = () => () => {};

export function VaultRepayDrawer({ position, isOpen, onClose }: VaultRepayDrawerProps) {
  const mounted = useSyncExternalStore(emptySubscribe, () => true, () => false);
  const [step, setStep] = useState<RepayStep>("input");
  const [amountStr, setAmountStr] = useState("");
  const [isFullRepay, setIsFullRepay] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [repaidTx, setRepaidTx] = useState<{ amount: number; unlocked: number; remainingDebt: number; txHash: string; explorerUrl: string | null } | null>(null);
  const [receiveOpen, setReceiveOpen] = useState(false);
  const [preflightNonce, setPreflightNonce] = useState(0);

  const [prevOpenKey, setPrevOpenKey] = useState("");
  const onAnotherSite = useOnAnotherSite();
  const [confirmEl, setConfirmEl] = useState<HTMLDivElement | null>(null);
  const { plain: confirmPlain } = useInPlainView(confirmEl, onAnotherSite);
  const confirmBlocked = onAnotherSite && !confirmPlain;
  const currentOpenKey = isOpen ? `${position?.id || ""}` : "";
  if (isOpen && prevOpenKey !== currentOpenKey) {
    setPrevOpenKey(currentOpenKey);
    setStep("input");
    setAmountStr("");
    setIsFullRepay(false);
    setErrorMsg("");
    setRepaidTx(null);
  }

  const { walletUsdcBalance, repay } = useVaults();

  const amount = parseFloat(amountStr) || 0;
  const borrowedUsdc = position?.borrowedUsdc ?? 0;
  const collateralShares = position?.collateralShares ?? 0;
  const zeroDebtCollateralOnly = borrowedUsdc <= 0 && collateralShares > 0;
  const isFull = zeroDebtCollateralOnly || isFullRepay || (borrowedUsdc > 0 && amount >= borrowedUsdc - 0.005);
  const actualRepay = zeroDebtCollateralOnly ? 0 : isFull ? borrowedUsdc : Math.min(amount, borrowedUsdc);
  const unlockedShares = isFull ? collateralShares : 0;
  const valid =
    Boolean(position) &&
    (zeroDebtCollateralOnly || (amount > 0 && amount <= borrowedUsdc + 1e-9 && amount <= walletUsdcBalance + 1e-9));
  const gasPreflight = useGasPreflight(
    "vault",
    "USDC",
    valid ? String(zeroDebtCollateralOnly ? 0.01 : actualRepay) : "",
    Boolean(isOpen && step === "input" && valid),
    preflightNonce,
  );

  const pendingKey = useBaseSubmission("vault");
  if (mounted && isOpen && pendingKey) return <BaseSubmission kind="vault" idempotencyKey={pendingKey} onClose={onClose} />;
  if (!mounted || !position) return null;

  const inputError =
    zeroDebtCollateralOnly
      ? null
      : amount > borrowedUsdc + 1e-9
        ? "Exceeds outstanding debt"
        : amount > walletUsdcBalance + 1e-9
          ? "Insufficient wallet USDC balance"
          : null;
  const inputHint = !zeroDebtCollateralOnly && !inputError && amount <= 0 ? "Enter a repay amount" : null;

  const handleNumeric = (val: string) => {
    if (/^\d*\.?\d*$/.test(val)) {
      setAmountStr(val);
      setIsFullRepay(false);
      setErrorMsg("");
    }
  };

  const setPct = (pct: number) => {
    const raw = Math.min(position.borrowedUsdc, walletUsdcBalance) * pct;
    const isMax = pct >= 1 && walletUsdcBalance >= position.borrowedUsdc;
    setIsFullRepay(isMax);
    if (isMax) {
      const exactSix = Math.floor(raw * 1_000_000) / 1_000_000;
      setAmountStr(exactSix > 0 ? exactSix.toFixed(6).replace(/\.?0+$/, "") : "");
    } else {
      const floored = Math.floor(raw * 100) / 100;
      setAmountStr(floored > 0 ? floored.toFixed(2) : "");
    }
    setErrorMsg("");
  };

  const handleConfirm = async () => {
    if (confirmBlocked) return;
    if (!valid) {
      setErrorMsg(amount > walletUsdcBalance ? "Insufficient wallet USDC balance" : "Enter a valid repay amount");
      return;
    }
    setStep("executing");
    try {
      const projectedRemainingDebt = isFull ? 0 : Math.max(0, borrowedUsdc - actualRepay);
      const res = await repay(position.id, actualRepay, isFull, gasPreflight?.route);
      if (res.pending) {
        setStep("input");
        return;
      }
      setRepaidTx({ amount: actualRepay, unlocked: unlockedShares, remainingDebt: projectedRemainingDebt, txHash: res.txHash ?? "", explorerUrl: res.explorerUrl ?? null });
      notifyAssetActivityChanged();
      setStep("success");
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Repay failed";
      setErrorMsg(message);
      toast.error(message);
      setStep("input");
    }
  };

  return (
    <DrawerPortal isOpen={isOpen} onClose={step === "executing" ? () => {} : onClose} zIndex="z-[110]">
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label={`Repay ${position.collateralSymbol} borrow position`}
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
        className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col max-h-[88dvh] transform-gpu"
      >
        <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />

        <div className={step === "success" ? "flex items-center justify-between px-6 pt-3 pb-1 shrink-0" : "flex items-center justify-between px-6 pt-3 pb-3 border-b border-border/40 shrink-0"}>
          {step === "success" ? (
            <FazerReceiptHeader onClose={onClose} />
          ) : (
            <>
              <h2 className="text-[19px] font-bold tracking-tight text-foreground">
                {step === "executing" ? "Processing Repay" : "Repay Debt"}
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

        <div className={step === "success" ? "flex-1 min-h-0 overflow-y-auto px-6 pb-4 pt-2 thin-scrollbar" : "flex-1 min-h-0 overflow-y-auto px-6 py-4 thin-scrollbar"}>
          {step === "input" ? (
            <div className="space-y-4">
              {/* Position summary */}
              <div className="rounded-[20px] border border-border/70 bg-muted/35 p-3.5 dark:bg-white/[0.035] space-y-2">
                <div className="flex items-center gap-2.5">
                  <Image src={position.collateralIcon} alt={position.collateralSymbol} width={28} height={28} unoptimized className="size-7 rounded-full object-cover shrink-0" />
                  <div className="min-w-0">
                    <p className="text-[14px] font-bold text-foreground">{position.collateralSymbol}</p>
                    <p className="text-[11.5px] text-muted-foreground truncate">{position.collateralName}</p>
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-2 pt-2 border-t fazer-hairline text-xs">
                  <div>
                    <span className="text-muted-foreground text-[11px]">Borrowed Debt</span>
                    <p className="font-semibold text-foreground mt-0.5 fazer-num">${position.borrowedUsdc.toFixed(2)}</p>
                  </div>
                  <div>
                    <span className="text-muted-foreground text-[11px]">Pledged</span>
                    <p className="font-semibold text-foreground mt-0.5 fazer-num truncate">
                      {formatStockAmount(position.collateralShares)} {position.collateralSymbol}
                    </p>
                  </div>
                  <div>
                    <span className="text-muted-foreground text-[11px]">Wallet USDC</span>
                    <p className="font-semibold text-foreground mt-0.5 fazer-num">${walletUsdcBalance.toFixed(2)}</p>
                  </div>
                </div>
              </div>

              {/* Repay amount input */}
              <div className="rounded-[20px] border border-border/70 bg-muted/35 p-3.5 dark:bg-white/[0.035]">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-muted-foreground">Repay Amount</span>
                  <span className="text-muted-foreground">
                    Debt <span className="font-semibold text-foreground fazer-num">${position.borrowedUsdc.toFixed(2)}</span>
                  </span>
                </div>
                <div className="mt-2 flex items-center gap-2.5">
                  <Image src="/brand/usdc-token.svg" alt="USDC" width={28} height={28} unoptimized className="size-7 rounded-full object-cover shrink-0" />
                  <input
                    type="text"
                    inputMode="decimal"
                    value={amountStr}
                    onChange={(e) => handleNumeric(e.target.value)}
                    placeholder="0.00"
                    className="min-w-0 flex-1 bg-transparent text-[22px] font-bold tracking-tight text-foreground outline-none placeholder:text-muted-foreground/50 fazer-num"
                  />
                  <span className="shrink-0 text-[13px] font-semibold text-muted-foreground">USDC</span>
                </div>
                <div className="mt-2.5 flex items-center gap-1.5">
                  {[{ l: "25%", p: 0.25 }, { l: "50%", p: 0.5 }, { l: "Max", p: 1 }].map((q) => (
                    <button
                      key={q.l}
                      type="button"
                      onClick={() => setPct(q.p)}
                      className="h-7 px-3 rounded-full bg-card border border-border/70 text-[11.5px] font-semibold text-foreground hover:bg-muted/70 active:scale-95 transition-all cursor-pointer"
                    >
                      {q.l}
                    </button>
                  ))}
                </div>
              </div>

              {/* Unlock summary */}
              <div className="rounded-[20px] border border-border/70 bg-card p-3.5 space-y-2">
                <div className="flex items-center justify-between text-[12.5px]">
                  <span className="font-medium text-muted-foreground">Collateral Unlocked</span>
                  <span className="font-semibold fazer-num text-foreground">
                    {amount > 0 ? `${formatStockAmount(unlockedShares)} ${position.collateralSymbol}` : "-"}
                  </span>
                </div>
                <div className="flex items-center justify-between text-[12.5px]">
                  <span className="font-medium text-muted-foreground">Remaining Debt</span>
                  <span className="font-semibold fazer-num text-foreground">
                    ${Math.max(0, position.borrowedUsdc - actualRepay).toFixed(2)}
                  </span>
                </div>
                <div className="flex items-center justify-between text-[12.5px]">
                  <span className="font-medium text-muted-foreground whitespace-nowrap">Network Fee</span>
                  <span className="font-semibold fazer-num text-foreground whitespace-nowrap text-right">{valid ? (gasPreflight?.displayFee ?? "Checking gas...") : "-"}</span>
                </div>
                {isFull && amount > 0 ? (
                  <p className="text-[11.5px] font-medium text-success">Full repay unlocks 100% of your pledged collateral</p>
                ) : null}
              </div>

            </div>
          ) : null}

          {step === "executing" ? (
            <VaultProcessingState
              assetSymbol={position.collateralSymbol}
              assetIcon={position.collateralIcon}
              direction="out-of-protocol"
              title="Repaying USDC debt on Base..."
              description={`Unlocking your ${position.collateralSymbol} collateral.`}
            />
          ) : null}

          {step === "success" && repaidTx ? (
            <FazerReceiptCard
              showHeader={false}
              title="Repay Successful"
              subtitle={`$${repaidTx.amount.toFixed(2)} USDC repaid - ${formatStockAmount(repaidTx.unlocked)} ${position.collateralSymbol} unlocked`}
              network={{ name: "Base", icon: "/brand/base.svg" }}
              networkFee={gasPreflight?.displayFee ?? "Base network gas"}
              fazerFee="0.00 USDC"
              txHash={repaidTx.txHash ? { hash: repaidTx.txHash, explorerUrl: repaidTx.explorerUrl } : undefined}
              expandedRows={[
                { label: "Repaid", value: `${repaidTx.amount.toFixed(2)} USDC` },
                { label: "Collateral Unlocked", value: `${formatStockAmount(repaidTx.unlocked)} ${position.collateralSymbol}` },
                { label: "Remaining Debt", value: `$${repaidTx.remainingDebt.toFixed(2)}` },
              ]}
              onDone={onClose}
              doneLabel="Done"
              hideActions
            />
          ) : null}
        </div>

        <WizardFooter hairline className="px-6">
        {step === "input" ? (
          <div className="w-full">
            {valid && gasPreflight?.route === "INSUFFICIENT_GAS" && gasPreflight.message ? (
              <p className="mb-2 text-center text-[13px] font-medium text-destructive">
                {gasPreflight.message}
                {gasPreflight.displayFee === "Unavailable"
                  ? <button type="button" onClick={() => setPreflightNonce((n) => n + 1)} className="underline font-semibold ml-1 cursor-pointer">Retry</button>
                  : <button type="button" onClick={() => setReceiveOpen(true)} className="underline font-semibold ml-1 cursor-pointer">Receive ETH</button>}
              </p>
            ) : inputError ? (
              <p className="mb-2 text-center text-[13px] font-medium text-destructive">{inputError}</p>
            ) : errorMsg ? (
              <p className="mb-2 text-center text-[13px] font-medium text-destructive">{errorMsg}</p>
            ) : inputHint ? (
              <p className="mb-2 text-center text-[13px] font-medium text-primary">{inputHint}</p>
            ) : null}
            <div ref={setConfirmEl}>
              <button
              type="button"
              disabled={!valid || !gasPreflight || !gasPreflight.canExecute || confirmBlocked}
              onClick={() => void handleConfirm()}
              className="h-12 w-full cursor-pointer rounded-full bg-theme-btn text-[15px] font-bold text-white shadow-sm transition-all hover:opacity-90 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {valid && !gasPreflight
                ? "Checking gas..."
                : zeroDebtCollateralOnly
                  ? "Withdraw Collateral"
                  : isFull && amount > 0
                    ? "Repay in Full"
                    : "Confirm Repay"}
              </button>
            </div>
          </div>
        ) : step === "success" ? (
          <FazerReceiptActions onDone={onClose} />
        ) : null}
        </WizardFooter>
      </motion.div>
      <ReceiveDrawer
        isOpen={receiveOpen}
        onClose={() => {
          setReceiveOpen(false);
          setPreflightNonce((n) => n + 1);
        }}
        zIndex="z-[120]"
      />
    </DrawerPortal>
  );
}
