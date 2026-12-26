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
import { cn } from "@/lib/utils";
import { VaultProcessingState } from "./safe-logo";
import type { BorrowMarket } from "../types";

export interface VaultBorrowDrawerProps {
  market: BorrowMarket | null;
  isOpen: boolean;
  onClose: () => void;
}

type BorrowStep = "input" | "executing" | "success";

const emptySubscribe = () => () => {};

function healthFactorClass(hf: number): string {
  if (hf >= 1.5) return "text-success";
  if (hf >= 1.2) return "text-amber-800 dark:text-amber-400";
  return "text-destructive";
}

function healthFactorLabel(hf: number): string {
  if (hf >= 1.5) return "Safe";
  if (hf >= 1.2) return "Moderate";
  return "High Risk";
}

export function VaultBorrowDrawer({ market, isOpen, onClose }: VaultBorrowDrawerProps) {
  const mounted = useSyncExternalStore(emptySubscribe, () => true, () => false);
  const [step, setStep] = useState<BorrowStep>("input");
  const [collateralStr, setCollateralStr] = useState("");
  const [borrowStr, setBorrowStr] = useState("");
  const onAnotherSite = useOnAnotherSite();
  const [confirmEl, setConfirmEl] = useState<HTMLDivElement | null>(null);
  const { plain: confirmPlain } = useInPlainView(confirmEl, onAnotherSite);
  const confirmBlocked = onAnotherSite && !confirmPlain;
  const [errorMsg, setErrorMsg] = useState("");
  const [receiveOpen, setReceiveOpen] = useState(false);
  const [preflightNonce, setPreflightNonce] = useState(0);
  const [txResult, setTxResult] = useState<{ txHash: string; explorerUrl: string | null }>({ txHash: "", explorerUrl: null });

  const [prevOpenKey, setPrevOpenKey] = useState("");
  const currentOpenKey = isOpen ? `${market?.id || ""}` : "";
  if (isOpen && prevOpenKey !== currentOpenKey) {
    setPrevOpenKey(currentOpenKey);
    setStep("input");
    setCollateralStr("");
    setBorrowStr("");
    setErrorMsg("");
    setTxResult({ txHash: "", explorerUrl: null });
  }

  const { stockBalances, borrow } = useVaults();

  const available = market ? (stockBalances[market.symbol] ?? 0) : 0;
  const collateralShares = parseFloat(collateralStr) || 0;
  // Null-NAV honesty: without an issuer price the USD figures simply do not exist - the UI
  // shows them as unavailable rather than computing fantasy zeros. Morpho itself prices
  // through the market oracle, so execution is unaffected.
  const priceUsd = market?.priceUsd ?? null;
  const collateralUsd = market && priceUsd !== null ? collateralShares * priceUsd : null;
  const lltvCapUsd = market && collateralUsd !== null ? collateralUsd * market.lltv : null;
  // The real borrow ceiling is the tighter of the LLTV allowance and the market's live free
  // liquidity - dust-liquidity markets must cap the input honestly instead of letting the user
  // type an amount the server would reject.
  const liquidityCapUsd = market?.liquidityUsd ?? 0;
  const maxBorrowUsdc = lltvCapUsd !== null ? Math.min(lltvCapUsd, liquidityCapUsd) : liquidityCapUsd;
  // Quick-select safety buffer: the pills and slider never prefill tighter than 95% of the LLTV
  // allowance (health factor ~1.05 at the top pill instead of exactly 1.00, where one price tick
  // liquidates the position). The typed input still honors the hard ceiling with the live health
  // factor beside it, and live liquidity caps both paths exactly as before.
  const lltvQuickCapUsd = lltvCapUsd !== null ? lltvCapUsd * 0.95 : null;
  const quickSelectCapUsd = lltvQuickCapUsd !== null ? Math.min(lltvQuickCapUsd, liquidityCapUsd) : liquidityCapUsd;
  const borrowUsdc = parseFloat(borrowStr) || 0;
  const hf = market && borrowUsdc > 0 && collateralUsd !== null ? (collateralUsd * market.lltv) / borrowUsdc : Infinity;
  const liquidationPrice = market && collateralShares > 0 && priceUsd !== null ? borrowUsdc / (collateralShares * market.lltv) : null;
  const sliderPct = quickSelectCapUsd > 0 ? Math.min(100, (borrowUsdc / quickSelectCapUsd) * 100) : 0;

  const priceUnavailable = Boolean(market) && priceUsd === null;
  const valid =
    Boolean(market) &&
    !priceUnavailable &&
    collateralShares > 0 &&
    collateralShares <= available + 1e-9 &&
    borrowUsdc > 0 &&
    borrowUsdc <= maxBorrowUsdc + 1e-9;
  const gasPreflight = useGasPreflight(
    "vault",
    market?.symbol ?? "USDC",
    valid ? String(collateralShares) : "",
    Boolean(isOpen && step === "input" && valid),
    preflightNonce,
  );

  const pendingKey = useBaseSubmission("vault");
  if (mounted && isOpen && pendingKey) return <BaseSubmission kind="vault" idempotencyKey={pendingKey} onClose={onClose} />;
  if (!mounted || !market) return null;

  const inputError =
    priceUnavailable
      ? `${market.symbol} has no live issuer price right now - borrowing is unavailable until the feed resumes.`
      : collateralShares > available + 1e-9
        ? `Exceeds available ${market.symbol} balance`
        : borrowUsdc > maxBorrowUsdc + 1e-9
          ? liquidityCapUsd < (lltvCapUsd ?? Infinity)
            ? `Only $${liquidityCapUsd.toFixed(2)} USDC is available to borrow in this market right now`
            : "Exceeds max borrowable USDC for this collateral"
          : null;
  const inputHint = !inputError && (collateralShares <= 0 || borrowUsdc <= 0) ? "Enter collateral and borrow amounts" : null;

  const handleNumeric = (setter: (v: string) => void) => (val: string) => {
    if (/^\d*\.?\d*$/.test(val)) {
      setter(val);
      setErrorMsg("");
    }
  };

  const setCollateralPct = (pct: number) => {
    // 8-decimal exact integer math: stocks carry 8 decimals, so a 1e6 floor would strand
    // the last two digits on Max. On-chain balances are always integer base units, so
    // rounding to the nearest unit exactly recovers them despite float64 noise.
    const units = BigInt(Number.isFinite(available) && available > 0 ? Math.round(available * 1e8) : 0);
    const partUnits = pct >= 1 ? units : (units * BigInt(Math.round(pct * 10_000))) / 10_000n;
    if (partUnits <= 0n) {
      setCollateralStr("");
    } else {
      const whole = partUnits / 100_000_000n;
      const frac = (partUnits % 100_000_000n).toString().padStart(8, "0").replace(/0+$/, "");
      setCollateralStr(frac ? `${whole.toString()}.${frac}` : whole.toString());
    }
    setErrorMsg("");
  };

  const setBorrowPct = (pct: number) => {
    setBorrowStr((quickSelectCapUsd * pct).toFixed(2));
    setErrorMsg("");
  };

  const handleConfirm = async () => {
    if (confirmBlocked) return;
    if (!valid) {
      setErrorMsg("Check your collateral and borrow amounts");
      return;
    }
    setStep("executing");
    try {
      const res = await borrow(market.id, collateralShares, borrowUsdc, gasPreflight?.route);
      if (res.pending) {
        setStep("input");
        return;
      }
      setTxResult({ txHash: res.txHash ?? "", explorerUrl: res.explorerUrl ?? null });
      notifyAssetActivityChanged();
      setStep("success");
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Borrow failed";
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
        aria-label={`Borrow USDC against ${market.symbol}`}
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
                {step === "executing" ? "Processing Borrow" : `Borrow USDC`}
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
              {/* Collateral input */}
              <div className="rounded-[20px] border border-border/70 bg-muted/35 p-3.5 dark:bg-white/[0.035]">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-muted-foreground">Collateral ({market.symbol})</span>
                  <span className="text-muted-foreground">
                    Balance <span className="font-semibold text-foreground">{formatStockAmount(available)} {market.symbol}</span>
                  </span>
                </div>
                <div className="mt-2 flex items-center gap-2.5">
                  <Image src={market.icon} alt={market.symbol} width={28} height={28} unoptimized className="size-7 rounded-full object-cover shrink-0" />
                  <input
                    type="text"
                    inputMode="decimal"
                    value={collateralStr}
                    onChange={(e) => handleNumeric(setCollateralStr)(e.target.value)}
                    placeholder="0.0"
                    className="min-w-0 flex-1 bg-transparent text-[22px] font-bold tracking-tight text-foreground outline-none placeholder:text-muted-foreground/50 fazer-num"
                  />
                  <span className="shrink-0 text-[13px] font-semibold text-muted-foreground fazer-num">
                    {collateralUsd !== null ? `$${collateralUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : "-"}
                  </span>
                </div>
                <div className="mt-2.5 flex items-center gap-1.5">
                  {[{ l: "25%", p: 0.25 }, { l: "50%", p: 0.5 }, { l: "Max", p: 1 }].map((q) => (
                    <button
                      key={q.l}
                      type="button"
                      onClick={() => setCollateralPct(q.p)}
                      className="h-7 px-3 rounded-full bg-card border border-border/70 text-[11.5px] font-semibold text-foreground hover:bg-muted/70 active:scale-95 transition-all cursor-pointer"
                    >
                      {q.l}
                    </button>
                  ))}
                </div>
              </div>

              {/* Borrow amount input */}
              <div className="rounded-[20px] border border-border/70 bg-muted/35 p-3.5 dark:bg-white/[0.035]">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-muted-foreground">Borrow USDC</span>
                  <span className="text-muted-foreground">
                    Max <span className="font-semibold text-foreground fazer-num">${maxBorrowUsdc.toFixed(2)}</span>
                  </span>
                </div>
                <div className="mt-2 flex items-center gap-2.5">
                  <Image src="/brand/usdc-token.svg" alt="USDC" width={28} height={28} unoptimized className="size-7 rounded-full object-cover shrink-0" />
                  <input
                    type="text"
                    inputMode="decimal"
                    value={borrowStr}
                    onChange={(e) => handleNumeric(setBorrowStr)(e.target.value)}
                    placeholder="0.00"
                    className="min-w-0 flex-1 bg-transparent text-[22px] font-bold tracking-tight text-foreground outline-none placeholder:text-muted-foreground/50 fazer-num"
                  />
                  <span className="shrink-0 text-[13px] font-semibold text-muted-foreground">USDC</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={sliderPct}
                  onChange={(e) => setBorrowPct(Number(e.target.value) / 100)}
                  className="mt-2.5 w-full accent-primary"
                  aria-label="Borrow percentage of maximum"
                />
                <div className="mt-1.5 flex items-center gap-1.5">
                  {[0.5, 0.8, 1].map((p) => {
                    const label =
                      p === 1
                        ? "Max"
                        : lltvCapUsd !== null && lltvCapUsd > 0 && quickSelectCapUsd > 0
                          ? `${Math.round(p * 100)}% ${healthFactorLabel(lltvCapUsd / (quickSelectCapUsd * p))}`
                          : `${Math.round(p * 100)}%`;
                    return (
                      <button
                        key={p}
                        type="button"
                        onClick={() => setBorrowPct(p)}
                        className="h-7 px-3 rounded-full bg-card border border-border/70 text-[11.5px] font-semibold text-foreground hover:bg-muted/70 active:scale-95 transition-all cursor-pointer"
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Risk summary */}
              <div className="rounded-[20px] border border-border/70 bg-card p-3.5 space-y-2">
                <div className="flex items-center justify-between text-[12.5px]">
                  <span className="font-medium text-muted-foreground">Borrow APY</span>
                  <span className="font-semibold fazer-num text-foreground">{market.borrowApy.toFixed(2)}%</span>
                </div>
                <div className="flex items-center justify-between text-[12.5px]">
                  <span className="font-medium text-muted-foreground">Health Factor</span>
                  {borrowUsdc > 0 ? (
                    <span className={cn("inline-flex items-center gap-1.5 text-[12px] font-semibold", healthFactorClass(hf))}>
                      {healthFactorLabel(hf)}
                      <span className="font-semibold fazer-num">{hf === Infinity ? "-" : hf.toFixed(2)}</span>
                    </span>
                  ) : (
                    <span className="text-muted-foreground font-semibold">-</span>
                  )}
                </div>
                <div className="flex items-center justify-between text-[12.5px]">
                  <span className="font-medium text-muted-foreground">Liquidation Price</span>
                  <span className="font-semibold fazer-num text-foreground">
                    {collateralShares > 0 && borrowUsdc > 0 && liquidationPrice !== null ? `$${liquidationPrice.toFixed(2)}` : "-"}
                  </span>
                </div>
                <div className="flex items-center justify-between text-[12.5px]">
                  <span className="font-medium text-muted-foreground">You&apos;ll Receive</span>
                  <span className="font-semibold fazer-num text-foreground">${borrowUsdc.toFixed(2)} USDC</span>
                </div>
                <div className="flex items-center justify-between text-[12.5px]">
                  <span className="font-medium text-muted-foreground">Available Liquidity</span>
                  <span className="font-semibold fazer-num text-foreground">${market.liquidityUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                </div>
                {valid ? (
                  <div className="flex items-center justify-between text-[12.5px]">
                    <span className="font-medium text-muted-foreground whitespace-nowrap">Network Fee</span>
                    <span className="font-semibold fazer-num text-foreground whitespace-nowrap text-right">{gasPreflight?.displayFee ?? "Checking gas..."}</span>
                  </div>
                ) : null}
                {market.liquidityUsd < 100 ? (
                  <p className="text-[11.5px] font-medium text-amber-800 dark:text-amber-400 pt-0.5">
                    Very low liquidity in this market right now - only small borrows can execute.
                  </p>
                ) : null}
              </div>

            </div>
          ) : null}

          {step === "executing" ? (
            <VaultProcessingState
              assetSymbol={market.symbol}
              assetIcon={market.icon}
              title="Borrowing USDC on Base..."
              description={`Locking ${market.symbol} collateral and releasing USDC to your wallet.`}
            />
          ) : null}

          {step === "success" ? (
            <FazerReceiptCard
              showHeader={false}
              title="Borrow Successful"
              subtitle={`${formatStockAmount(collateralShares)} ${market.symbol} locked - $${borrowUsdc.toFixed(2)} USDC received`}
              network={{ name: "Base", icon: "/brand/base.svg" }}
              networkFee={gasPreflight?.displayFee ?? "Base network gas"}
              fazerFee="0.00 USDC"
              txHash={txResult.txHash ? { hash: txResult.txHash, explorerUrl: txResult.explorerUrl } : undefined}
              expandedRows={[
                { label: "Collateral Locked", value: `${formatStockAmount(collateralShares)} ${market.symbol}` },
                { label: "Borrowed", value: `${borrowUsdc.toFixed(2)} USDC` },
                { label: "Borrow APY", value: `${market.borrowApy.toFixed(2)}%` },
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
              className="h-12 w-full cursor-pointer rounded-full bg-theme-btn px-6 text-[14.5px] sm:text-[15px] font-bold text-white shadow-sm transition-all hover:opacity-90 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
            >
              {valid && !gasPreflight ? "Checking gas..." : "Confirm Borrow"}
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
