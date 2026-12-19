"use client";

import { motion, AnimatePresence } from "motion/react";
import Image from "next/image";
import { useState, useRef, useEffect } from "react";
import {
  ChevronDown,
  ChevronUp,
  RotateCw,
  Check,
  AlertCircle,
  Globe,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
} from "lucide-react";
import { cctpChainsForMode, explorerTxUrl, type CctpChainId } from "@/lib/cctp-chains";
import { parseUsdc } from "@/lib/chain";
import { networkModeHeaders, useNetworkMode } from "@/lib/network-mode-client";
import { useSpendSettings } from "@/lib/use-spend-settings";
import { useQuickSettings } from "@/components/quick-settings-drawer";
import { NumericKeypad, computePercentageAmount } from "@/components/numeric-keypad";
import { SpendLimitAlert } from "@/components/spend-limit-alert";
import { FazerReceiptCard } from "@/components/fazer-receipt";
import { useGateway } from "../gateway-context";
import { GATEWAY_CHAINS } from "../chains";
import type { GatewayChain } from "../types";
import { cn } from "@/lib/utils";

function getAmountTypography(len: number) {
  if (len <= 6) {
    return {
      numClass: "text-[58px] sm:text-[66px] font-light",
      usdcClass: "text-[18px] sm:text-[20px]",
      gapClass: "ml-1.5",
      translateClass: "-translate-x-5",
      approxCharWidth: 32,
    };
  }
  if (len === 7) {
    return {
      numClass: "text-[46px] sm:text-[50px] font-light",
      usdcClass: "text-[16px] sm:text-[18px]",
      gapClass: "ml-1.5",
      translateClass: "-translate-x-4",
      approxCharWidth: 26,
    };
  }
  if (len === 8) {
    return {
      numClass: "text-[38px] sm:text-[42px] font-normal",
      usdcClass: "text-[14px] sm:text-[16px]",
      gapClass: "ml-1",
      translateClass: "-translate-x-3.5",
      approxCharWidth: 22,
    };
  }
  if (len <= 11) {
    return {
      numClass: "text-[28px] sm:text-[32px] font-normal",
      usdcClass: "text-[13px] sm:text-[14px]",
      gapClass: "ml-1",
      translateClass: "-translate-x-3",
      approxCharWidth: 16,
    };
  }
  if (len <= 15) {
    return {
      numClass: "text-[23px] sm:text-[26px] font-normal",
      usdcClass: "text-[12px] sm:text-[13px]",
      gapClass: "ml-1",
      translateClass: "-translate-x-2.5",
      approxCharWidth: 13,
    };
  }
  return {
    numClass: "text-[20px] sm:text-[22px] font-normal",
    usdcClass: "text-[11px] sm:text-[12px]",
    gapClass: "ml-1",
    translateClass: "-translate-x-2",
    approxCharWidth: 11,
  };
}

export function isGatewayDepositChainEnabled(chainId: CctpChainId, networkMode: "mainnet" | "testnet"): boolean {
  const cfg = cctpChainsForMode(networkMode)[chainId];
  return Boolean(cfg && !cfg.isSolana && cfg.gaslessRouter);
}

interface GatewayDepositFormProps {
  isDrawer?: boolean;
  onMintOnAnotherChain?: (amount: string, token: "USDC" | "EURC") => void;
}

export function GatewayDepositForm({
  isDrawer = false,
  onMintOnAnotherChain,
}: GatewayDepositFormProps = {}) {
  const [networkMode] = useNetworkMode();
  const {
    sourceBalances,
    activeDeposit,
    startDeposit,
    resetDeposit,
  } = useGateway();

  // Default to null so neither chain nor token is pre-selected
  const [selectedChain, setSelectedChain] = useState<GatewayChain | null>(null);
  const [lastNetworkMode, setLastNetworkMode] = useState(networkMode);
  if (networkMode !== lastNetworkMode) {
    setLastNetworkMode(networkMode);
    if (selectedChain && !isGatewayDepositChainEnabled(selectedChain.id, networkMode)) setSelectedChain(null);
  }
  const [selectedToken, setSelectedToken] = useState<"USDC" | "EURC" | null>(null);
  const [amount, setAmount] = useState<string>("");
  const [isChainPickerOpen, setIsChainPickerOpen] = useState(false);
  const [isTokenPickerOpen, setIsTokenPickerOpen] = useState(false);
  const [showFeeDetails, setShowFeeDetails] = useState(false);
  // Two-step wizard: "entry" (chain/token + amount + keypad + Preview) -> "review" (details + Deposit).
  const [step, setStep] = useState<"entry" | "review">("entry");

  const wrapperRef = useRef<HTMLDivElement>(null);
  const formCardRef = useRef<HTMLDivElement>(null);
  const actionButtonRef = useRef<HTMLDivElement>(null);
  const [lockedMinHeight, setLockedMinHeight] = useState<number | null>(null);

  const isDepositActiveOrDone = Boolean(
    activeDeposit && (activeDeposit.isActive || activeDeposit.isCompleted || activeDeposit.isFailed)
  );
  const isExecuting = Boolean(activeDeposit?.isActive);

  // Derive active chain & token so when activeDeposit is present or reloaded, UI never falls back to "Select chain"
  const activeChain = selectedChain || (activeDeposit ? activeDeposit.sourceChain : null);
  const activeToken = selectedToken || (activeDeposit ? (activeDeposit.token || "USDC") : null);

  const displayAmount = activeDeposit ? activeDeposit.amount : amount;
  const typography = getAmountTypography((displayAmount || "0").length);

  // Source wallet balance for current chain (if selected)
  const walletBalance = activeChain ? (sourceBalances[activeChain.id] ?? 0) : 0;
  const numAmount = parseFloat(amount) || 0;
  const isInsufficientBalance = Boolean(selectedChain && selectedToken && numAmount > walletBalance);
  const hasAmountError = Boolean(!isDepositActiveOrDone && selectedToken && numAmount > 0 && isInsufficientBalance);

  // Live hybrid deposit quote (Arc = free; other chains check user gas vs backend gas sponsorship)
  const [liveDepositQuote, setLiveDepositQuote] = useState<{
    key: string;
    mode: "free" | "user_gas" | "hybrid_sponsored" | "insufficient_gas";
    canDeposit: boolean;
    reason: string | null;
    gasSymbol: string;
    estimatedGasNative: string;
    gasFeeUsdc: string;
    netDepositUsdc: string;
  } | null>(null);
  const [resolvedQuoteKey, setResolvedQuoteKey] = useState<string | null>(null);

  const quoteKey =
    selectedChain && selectedToken && numAmount > 0 && !isInsufficientBalance
      ? `${networkMode}:${selectedChain.id}:${amount}`
      : null;

  useEffect(() => {
    if (!selectedChain || !quoteKey) {
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const res = await fetch(
            `/api/gateway/deposit/quote?chain=${encodeURIComponent(selectedChain.id)}&amount=${encodeURIComponent(amount)}`,
            { cache: "no-store", signal: controller.signal, headers: networkModeHeaders(undefined, networkMode) },
          );
          if (!res.ok || controller.signal.aborted) return;
          const q = (await res.json()) as {
            mode?: "free" | "user_gas" | "hybrid_sponsored" | "insufficient_gas";
            canDeposit?: boolean;
            reason?: string | null;
            gasSymbol?: string;
            estimatedGasNative?: string;
            gasFeeUsdc?: string;
            netDepositUsdc?: string;
          };
          if (!controller.signal.aborted && q.mode) {
            setLiveDepositQuote({
              key: quoteKey,
              mode: q.mode,
              canDeposit: q.canDeposit !== false,
              reason: q.reason ?? null,
              gasSymbol: q.gasSymbol ?? selectedChain.gasSymbol,
              estimatedGasNative: q.estimatedGasNative ?? "0.0002",
              gasFeeUsdc: q.gasFeeUsdc ?? "0.00",
              netDepositUsdc: q.netDepositUsdc ?? numAmount.toFixed(2),
            });
          }
        } catch {
          // ignore abort / fallback gracefully
        } finally {
          if (!controller.signal.aborted) {
            setResolvedQuoteKey(quoteKey);
          }
        }
      })();
    }, 250);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [selectedChain, amount, numAmount, quoteKey, networkMode]);

  const activeDepositQuote =
    quoteKey && liveDepositQuote?.key === quoteKey ? liveDepositQuote : null;
  const isPreparingQuote = Boolean(
    selectedChain &&
    quoteKey &&
    resolvedQuoteKey !== quoteKey &&
    !activeDepositQuote,
  );
  const gasBlockedReason =
    activeDepositQuote && !activeDepositQuote.canDeposit ? activeDepositQuote.reason : null;

  const { openQuickSettings } = useQuickSettings();
  const spendSettings = useSpendSettings();
  const parsedAmountUnits =
    amount && /^\d+(\.\d{1,6})?$/.test(amount) ? parseUsdc(amount) : 0n;
  const isOverDailyLimit = Boolean(
    spendSettings.applyLimitsInternal &&
      spendSettings.loaded &&
      parsedAmountUnits > 0n &&
      parsedAmountUnits > spendSettings.remainingUnits,
  );

  let disabledLabel = "Enter an amount";
  if (!selectedChain) {
    disabledLabel = "Select a network";
  } else if (!selectedToken) {
    disabledLabel = "Select a token";
  } else if (!amount || numAmount <= 0) {
    disabledLabel = "Enter an amount";
  } else if (isInsufficientBalance) {
    disabledLabel = "Insufficient balance";
  } else if (isOverDailyLimit) {
    disabledLabel = "Exceeds daily limit";
  } else if (gasBlockedReason) {
    disabledLabel = "Insufficient Gas";
  }

  const isDepositDisabled =
    !selectedChain ||
    !selectedToken ||
    numAmount <= 0 ||
    isInsufficientBalance ||
    isOverDailyLimit ||
    isPreparingQuote ||
    Boolean(gasBlockedReason) ||
    isExecuting;

  // Details box & button show only after chain, token, and a valid amount (> 0) are entered
  const showDetailsAndAction = Boolean(
    selectedChain &&
    selectedToken &&
    numAmount > 0 &&
    !isInsufficientBalance &&
    !isChainPickerOpen &&
    !isTokenPickerOpen
  );

  // Preview CTA (Step 1) unlocks on the same input validity as the review body,
  // minus quote-dependent checks (preparing/gas) which surface on Step 2.
  let previewLabel = "Enter an amount";
  if (!selectedChain) {
    previewLabel = "Select a network";
  } else if (!selectedToken) {
    previewLabel = "Select a token";
  } else if (!amount || numAmount <= 0) {
    previewLabel = "Enter an amount";
  } else if (isInsufficientBalance) {
    previewLabel = "Insufficient balance";
  } else if (isOverDailyLimit) {
    previewLabel = "Exceeds daily limit";
  } else {
    previewLabel = "Preview";
  }
  const isPreviewDisabled =
    !selectedChain ||
    !selectedToken ||
    numAmount <= 0 ||
    isInsufficientBalance ||
    isOverDailyLimit;
  const isPreviewLimitActionable =
    isPreviewDisabled && disabledLabel === "Exceeds daily limit";

  const handlePreview = () => {
    if (isPreviewDisabled) return;
    setShowFeeDetails(false);
    setStep("review");
  };

  const handleResetDeposit = () => {
    resetDeposit();
    setStep("entry");
  };

  // Desktop Enter on Step 1 -> Preview (mirrors CTA tap)
  useEffect(() => {
    if (step !== "entry" || isDepositActiveOrDone) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || e.defaultPrevented) return;
      if (isChainPickerOpen || isTokenPickerOpen) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [role='option']")) return;
      if (!isPreviewDisabled) {
        e.preventDefault();
        handlePreview();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  // Auto-scroll form card cleanly to top when details expand (including after Try Again) so top balance card isn't half-cut
  useEffect(() => {
    if (showDetailsAndAction && !isDepositActiveOrDone) {
      const t1 = setTimeout(() => {
        formCardRef.current?.scrollIntoView({
          behavior: "smooth",
          block: "start",
        });
      }, 100);
      const t2 = setTimeout(() => {
        formCardRef.current?.scrollIntoView({
          behavior: "smooth",
          block: "start",
        });
      }, 360);
      return () => {
        clearTimeout(t1);
        clearTimeout(t2);
      };
    }
  }, [showDetailsAndAction, isDepositActiveOrDone]);

  useEffect(() => {
    if (showFeeDetails) {
      const t = setTimeout(() => {
        actionButtonRef.current?.scrollIntoView({
          behavior: "smooth",
          block: "end",
        });
      }, 150);
      return () => clearTimeout(t);
    }
  }, [showFeeDetails]);

  const handleStartDeposit = () => {
    if (isDepositDisabled || !selectedChain) return;
    startDeposit({
      sourceChain: selectedChain,
      amount: amount || "0",
      token: selectedToken || "USDC",
    });
  };

  const showProgressCard = Boolean((isDepositActiveOrDone || activeDeposit?.isFailed) && activeDeposit);

  return (
    <div
      ref={wrapperRef}
      style={lockedMinHeight ? { minHeight: `${lockedMinHeight}px` } : undefined}
      className="w-full space-y-4"
    >
      {/* Deposit Form Card: Shrinks smoothly to compact Amount + Chain + Token during execution (Bridge UI style).
          Every region height-animates itself (same idiom as the status card below), so the card
          morphs continuously instead of snapping or sliding. */}
      <div
        ref={formCardRef}
        className="scroll-mt-4 rounded-[28px] sm:rounded-[32px] bg-card border border-border/80 shadow-xs p-4 sm:p-5"
      >
        {/* Top chrome morphs in place: amount+selectors ↔ Back header via synchronized height
            collapse/expand (the same idiom the status card and fee rows use), no slides, no
            absolute pops, nothing unmounts in one frame. */}
        <AnimatePresence initial={false}>
        {isDepositActiveOrDone || step === "entry" ? (
        <motion.div
          key="gateway-deposit-entry"
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: "auto" }}
          exit={{ opacity: 0, height: 0 }}
          transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
          className={isChainPickerOpen || isTokenPickerOpen ? "" : "overflow-hidden"}
        >
        <>
        {/* 1. Deposit Amount Display (driven by built-in NumericKeypad, zero native OS keyboard disruption) */}
        <div
          className={cn(
            "flex flex-col items-center justify-center pt-1 pb-1 select-none transition-all duration-300",
            isDepositActiveOrDone ? "min-h-[56px]" : "min-h-[76px]"
          )}
        >
          <div
            role="status"
            aria-label="Deposit amount"
            className={cn("relative flex items-center justify-center transition-transform duration-200 ease-out", activeToken ? typography.translateClass : "")}
          >
            <span
              style={{
                fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
              }}
              className={cn(
                "text-center tracking-tight leading-none py-1 transition-[font-size,line-height] duration-200 ease-out fazer-num",
                !displayAmount
                  ? "text-slate-300 dark:text-slate-700"
                  : hasAmountError
                    ? "text-destructive"
                    : "text-foreground",
                typography.numClass
              )}
            >
              {displayAmount || "0"}
            </span>
            {activeToken ? (
              <span
                className={cn(
                  "absolute left-full top-1/2 -translate-y-1/2 font-normal text-muted-foreground/80 select-none whitespace-nowrap leading-none transition-[font-size,left] duration-200 ease-out",
                  typography.gapClass,
                  typography.usdcClass
                )}
              >
                {activeToken}
              </span>
            ) : null}
          </div>

          {/* Balance pill with click-to-max */}
          <AnimatePresence initial={false}>
            {!isDepositActiveOrDone && selectedChain && selectedToken && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                transition={{ duration: 0.25 }}
                className="overflow-hidden w-full flex justify-center mt-2"
              >
                {hasAmountError ? (
                  <div className="flex items-center gap-1.5 text-[12px] font-medium text-destructive">
                    <AlertCircle className="size-3.5 shrink-0 fill-destructive text-white dark:text-slate-900" />
                    <span>You have {walletBalance.toFixed(2)} {selectedToken} on {selectedChain.shortName}</span>
                    <button
                      type="button"
                      onClick={() => setAmount(computePercentageAmount(walletBalance, 1))}
                      className="ml-1 px-2.5 py-0.5 rounded-full bg-slate-100 dark:bg-white/10 text-destructive text-[11px] font-bold hover:bg-slate-200/80 dark:hover:bg-white/15 transition-colors cursor-pointer"
                    >
                      Max
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <div className="px-3.5 py-1 rounded-full bg-slate-100 dark:bg-secondary/60 border border-slate-200/60 dark:border-white/5 text-[12px] font-medium text-muted-foreground whitespace-nowrap">
                      Balance: {walletBalance.toFixed(2)} {selectedToken}
                    </div>
                    <button
                      type="button"
                      onClick={() => setAmount(computePercentageAmount(walletBalance, 1))}
                      className="px-3 py-1 rounded-full bg-sky-50 dark:bg-sky-950/40 text-sky-600 dark:text-sky-400 text-[12px] font-bold hover:bg-sky-100 dark:hover:bg-sky-900/50 transition-colors cursor-pointer"
                    >
                      Max
                    </button>
                  </div>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* 2. Chain & Token Selector: Balanced 2-Pill Row (No external labels) */}
        <div className="relative grid grid-cols-2 gap-2.5 mt-4 pt-4 border-t fazer-hairline">
          {/* Chain Selector Pill */}
          <button
            type="button"
            disabled={isDepositActiveOrDone}
            onClick={() => {
              if (isDepositActiveOrDone) return;
              setIsChainPickerOpen(!isChainPickerOpen);
              setIsTokenPickerOpen(false);
            }}
            className={cn(
              "w-full h-11 px-3.5 rounded-full border flex items-center justify-between gap-2 transition-all cursor-pointer",
              isDepositActiveOrDone ? "cursor-default opacity-85" : "cursor-pointer",
              isChainPickerOpen
                ? "border-foreground/80 dark:border-white/80 bg-slate-100 dark:bg-slate-800 ring-2 ring-foreground/15 dark:ring-white/20"
                : "border-border/80 bg-slate-50 dark:bg-secondary hover:bg-slate-100 dark:hover:bg-accent"
            )}
          >
            <div className="flex items-center gap-2 min-w-0">
              {activeChain ? (
                <>
                  <Image
                    src={activeChain.icon}
                    alt={activeChain.name}
                    width={20}
                    height={20}
                    className="size-5 rounded-full shrink-0"
                  />
                  <span className="text-[13.5px] font-semibold text-foreground truncate">
                    {activeChain.shortName}
                  </span>
                </>
              ) : (
                <>
                  <Globe className="size-4.5 text-muted-foreground shrink-0" />
                  <span className="text-[13px] font-medium text-muted-foreground truncate">
                    Select chain
                  </span>
                </>
              )}
            </div>
            <ChevronUp
              className={cn(
                "size-3.5 text-muted-foreground shrink-0 transition-transform duration-150",
                isChainPickerOpen && "rotate-180",
              )}
            />
          </button>

          {/* Token Selector Pill */}
          <button
            type="button"
            disabled={isDepositActiveOrDone}
            onClick={() => {
              if (isDepositActiveOrDone) return;
              setIsTokenPickerOpen(!isTokenPickerOpen);
              setIsChainPickerOpen(false);
            }}
            className={cn(
              "w-full h-11 px-3.5 rounded-full border flex items-center justify-between gap-2 transition-all cursor-pointer",
              isDepositActiveOrDone ? "cursor-default opacity-85" : "cursor-pointer",
              isTokenPickerOpen
                ? "border-foreground/80 dark:border-white/80 bg-slate-100 dark:bg-slate-800 ring-2 ring-foreground/15 dark:ring-white/20"
                : "border-border/80 bg-slate-50 dark:bg-secondary hover:bg-slate-100 dark:hover:bg-accent"
            )}
          >
            <div className="flex items-center gap-2 min-w-0">
              {activeToken ? (
                <>
                  <Image
                    src={activeToken === "EURC" ? "/brand/eurc-token.svg" : "/brand/usdc-token.svg"}
                    alt={activeToken}
                    width={20}
                    height={20}
                    className="size-5 rounded-full shrink-0"
                  />
                  <span className="text-[13.5px] font-bold text-foreground truncate">
                    {activeToken}
                  </span>
                </>
              ) : (
                <span className="text-[13px] font-medium text-muted-foreground truncate">
                  Select token
                </span>
              )}
            </div>
            <ChevronUp
              className={cn(
                "size-3.5 text-muted-foreground shrink-0 transition-transform duration-150",
                isTokenPickerOpen && "rotate-180",
              )}
            />
          </button>

          {/* Network Selection Popover: Clean, medium width, no search bar */}
          {isChainPickerOpen ? (
            <>
              <div
                className="fixed inset-0 z-30"
                onClick={() => setIsChainPickerOpen(false)}
              />
              <div
                className="absolute bottom-12.5 left-0 origin-bottom z-40 w-52 sm:w-56 rounded-[24px] bg-card border border-border/80 shadow-none p-2 animate-in fade-in zoom-in-95 duration-150 max-h-56 sm:max-h-64 overflow-y-auto thin-scrollbar space-y-1"
              >
                {GATEWAY_CHAINS.map((c) => {
                  const isSelected = selectedChain?.id === c.id;
                  const enabled = isGatewayDepositChainEnabled(c.id, networkMode);
                  return (
                    <button
                      key={c.id}
                      type="button"
                      disabled={!enabled}
                      onClick={() => {
                        if (!enabled) return;
                        setSelectedChain(c);
                        setIsChainPickerOpen(false);
                      }}
                      className={cn(
                        "w-full flex items-center justify-between p-2 rounded-2xl transition-colors",
                        enabled ? "cursor-pointer" : "cursor-not-allowed opacity-50",
                        isSelected
                          ? "bg-slate-100/90 dark:bg-slate-800"
                          : enabled
                            ? "hover:bg-muted/70"
                            : ""
                      )}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <Image
                          src={c.icon}
                          alt={c.name}
                          width={22}
                          height={22}
                          className="size-5.5 rounded-full shrink-0"
                        />
                        <span className="text-[13.5px] font-semibold text-foreground truncate">
                          {c.shortName}
                        </span>
                      </div>

                      {!enabled ? (
                        <span className="text-[11px] font-medium text-muted-foreground shrink-0">Unavailable</span>
                      ) : isSelected ? (
                        <Check className="size-4 text-primary stroke-[2.2] shrink-0" />
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </>
          ) : null}

          {/* Token Selection Popover */}
          {isTokenPickerOpen ? (
            <>
              <div
                className="fixed inset-0 z-30"
                onClick={() => setIsTokenPickerOpen(false)}
              />
              <div
                className="absolute bottom-12.5 right-0 origin-bottom z-40 w-48 sm:w-52 rounded-[24px] bg-card border border-border/80 shadow-none p-2 animate-in fade-in zoom-in-95 duration-150 space-y-1"
              >
                {/* USDC Active Option */}
                <button
                  type="button"
                  onClick={() => {
                    setSelectedToken("USDC");
                    setIsTokenPickerOpen(false);
                  }}
                  className={cn(
                    "w-full flex items-center justify-between p-2.5 rounded-2xl transition-colors cursor-pointer",
                    selectedToken === "USDC"
                      ? "bg-slate-100/90 dark:bg-slate-800"
                      : "hover:bg-muted/70"
                  )}
                >
                  <div className="flex items-center gap-2.5">
                    <Image
                      src="/brand/usdc-token.svg"
                      alt="USDC"
                      width={24}
                      height={24}
                      className="size-6 rounded-full shrink-0"
                    />
                    <div className="text-left">
                      <div className="text-[14px] font-bold text-foreground leading-tight">
                        USDC
                      </div>
                      <div className="text-[12px] text-muted-foreground leading-tight">
                        USD Coin
                      </div>
                    </div>
                  </div>
                  {selectedToken === "USDC" && (
                    <Check className="size-4.5 text-primary stroke-[2.2]" />
                  )}
                </button>

                {/* EURC Option (Low Visibility / Disabled) */}
                <div
                  className="w-full flex items-center justify-between p-2.5 rounded-2xl opacity-45 cursor-not-allowed select-none"
                  title="EURC Gateway support is coming soon"
                >
                  <div className="flex items-center gap-2.5">
                    <Image
                      src="/brand/eurc-token.svg"
                      alt="EURC"
                      width={24}
                      height={24}
                      className="size-6 rounded-full shrink-0"
                    />
                    <div className="text-left">
                      <div className="text-[14px] font-bold text-foreground leading-tight">
                        EURC
                      </div>
                      <div className="text-[12px] text-muted-foreground leading-tight">
                        Euro Coin
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </>
          ) : null}
        </div>
        </>

        {/* Built-in Numeric Keypad + Preview CTA, collapses in place while a deposit runs so
            the compact card settles without snapping (matches the Bridge/Send sheets). */}
        <AnimatePresence initial={false}>
        {!isDepositActiveOrDone && step === "entry" ? (
        <motion.div
          key="gateway-deposit-controls"
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: "auto" }}
          exit={{ opacity: 0, height: 0 }}
          transition={{ duration: 0.26, ease: [0.16, 1, 0.3, 1] }}
          className="overflow-hidden"
        >
          <NumericKeypad
            value={amount}
            onChange={setAmount}
            balance={walletBalance}
            showPercentages={Boolean(selectedChain && selectedToken)}
            disabled={isDepositActiveOrDone}
            keyboardActive={!isDepositActiveOrDone && !isChainPickerOpen && !isTokenPickerOpen}
            compact
            className="mt-3"
          />
              <SpendLimitAlert
                open={isOverDailyLimit}
                action="deposit"
                dailyLimit={spendSettings.dailyLimitStr}
                remaining={spendSettings.remainingStr}
                amount={amount}
                onCancel={() => setAmount("")}
              />
              <div className="flex justify-center pt-4">
                <button
                  type="button"
                  disabled={isPreviewDisabled && !isPreviewLimitActionable}
                  onClick={
                    isPreviewLimitActionable
                      ? () => openQuickSettings("spending")
                      : handlePreview
                  }
                  className={cn(
                    "h-11 px-9 min-w-[170px] rounded-full text-[14px] font-semibold tracking-tight transition-all select-none flex items-center justify-center",
                    isPreviewLimitActionable
                      ? "w-full sm:w-auto bg-slate-100 dark:bg-slate-800/60 text-slate-400 dark:text-slate-500 hover:bg-slate-200/80 dark:hover:bg-slate-800 hover:text-slate-600 dark:hover:text-slate-300 border border-slate-200/60 dark:border-white/5 cursor-pointer active:scale-95"
                      : isPreviewDisabled
                        ? "w-full sm:w-auto bg-slate-100 dark:bg-slate-800/60 text-slate-400 dark:text-slate-500 cursor-not-allowed border border-slate-200/60 dark:border-white/5"
                        : "w-full sm:w-auto bg-theme-btn text-white shadow-none hover:brightness-110 active:scale-95 cursor-pointer",
                  )}
                >
                  {previewLabel}
                </button>
              </div>
        </motion.div>
        ) : null}
        </AnimatePresence>
        </motion.div>
        ) : step === "review" && selectedChain ? (
        <motion.div
          key="gateway-deposit-review"
          initial={{ opacity: 0, height: 0, marginTop: 0 }}
          animate={{ opacity: 1, height: "auto", marginTop: 16 }}
          exit={{ opacity: 0, height: 0, marginTop: 0 }}
          transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
          className="overflow-hidden space-y-4"
        >
          {/* Step 2 review header (Back + title) */}
          <div className="relative flex items-center justify-between h-9">
            <button
              type="button"
              onClick={() => setStep("entry")}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-full bg-muted/60 hover:bg-muted active:scale-95 text-foreground text-[13px] font-medium transition-all cursor-pointer group shrink-0"
              aria-label="Back"
            >
              <ArrowLeft className="size-3.5 stroke-[2.2] group-hover:-translate-x-0.5 transition-transform" />
              <span>Back</span>
            </button>
            <span className="absolute left-1/2 -translate-x-1/2 text-[15px] font-bold tracking-tight text-foreground">
              Review Deposit
            </span>
            <div className="w-[64px] shrink-0" />
          </div>
              {/* Route & amount hero summary */}
              <div className="rounded-[24px] bg-muted/60 dark:bg-card/60 border border-border/80 dark:border-border p-4 flex flex-col items-center gap-1.5">
                <span className="text-[26px] sm:text-[30px] font-extrabold tracking-tight fazer-num text-foreground leading-none">
                  {amount || "0"}{" "}
                  <span className="text-[15px] sm:text-[17px] font-semibold text-muted-foreground">
                    {activeToken || "USDC"}
                  </span>
                </span>
                <div className="flex items-center gap-2 text-[13px] font-semibold text-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <Image
                      src={selectedChain.icon}
                      alt={selectedChain.name}
                      width={18}
                      height={18}
                      className="size-4.5 rounded-full"
                    />
                    {selectedChain.shortName}
                  </span>
                  <ArrowRight className="size-3.5 text-muted-foreground" />
                  <span>Gateway Balance</span>
                </div>
              </div>

              {/* Fee Breakdown Card, every row strictly single-line */}
              <div className="rounded-[24px] bg-muted/60 dark:bg-card/60 border border-border/80 dark:border-border p-4 space-y-3 text-[13px] overflow-hidden">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[#64748b] dark:text-slate-400 font-medium shrink-0">
                    Destination
                  </span>
                  <span className="font-bold text-slate-900 dark:text-white text-right whitespace-nowrap">
                    Gateway Balance
                  </span>
                </div>

                <div className="flex items-center justify-between gap-3">
                  <span className="text-[#64748b] dark:text-slate-400 font-medium shrink-0">
                    Indexing Time
                  </span>
                  <span className="font-bold text-slate-900 dark:text-white text-right whitespace-nowrap fazer-num">
                    10s - 1 min
                  </span>
                </div>

                <div className="flex items-center justify-between gap-3">
                  <span className="text-[#64748b] dark:text-slate-400 font-medium shrink-0">
                    Network Fee
                  </span>
                  {selectedChain.id === "arc" ? (
                    <span className="font-bold text-success text-right whitespace-nowrap fazer-num">
                      0.00 USDC (Free)
                    </span>
                  ) : isPreparingQuote ? (
                    <span className="font-semibold text-muted-foreground text-right whitespace-nowrap">
                      Checking gas...
                    </span>
                  ) : activeDepositQuote?.mode === "hybrid_sponsored" ? (
                    <span className="font-bold text-slate-900 dark:text-white text-right whitespace-nowrap fazer-num">
                      {activeDepositQuote.gasFeeUsdc} USDC
                    </span>
                  ) : activeDepositQuote?.mode === "user_gas" ? (
                    <span className="font-bold text-slate-900 dark:text-white text-right whitespace-nowrap fazer-num">
                      ~{activeDepositQuote.estimatedGasNative} {activeDepositQuote.gasSymbol}
                    </span>
                  ) : (
                    <span className="font-semibold text-muted-foreground text-right whitespace-nowrap fazer-num">
                      ~0.0002 {selectedChain.gasSymbol}
                    </span>
                  )}
                </div>

                {/* Collapsible details toggle */}
                <div>
                  <button
                    type="button"
                    onClick={() => setShowFeeDetails(!showFeeDetails)}
                    className="w-full flex items-center justify-between text-[#64748b] dark:text-slate-400 hover:text-foreground font-medium transition-colors cursor-pointer select-none"
                  >
                    <span>More Details</span>
                    {showFeeDetails ? (
                      <ChevronUp className="size-4 stroke-[2.2]" />
                    ) : (
                      <ChevronDown className="size-4 stroke-[2.2]" />
                    )}
                  </button>

                  <AnimatePresence initial={false}>
                    {showFeeDetails ? (
                      <motion.div
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: "auto", opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.25 }}
                        className="overflow-hidden"
                      >
                        <div className="mt-2.5 pt-2.5 border-t border-slate-200/70 dark:border-white/10 space-y-2 text-[12.5px]">
                          <div className="flex items-center justify-between gap-3">
                            <span className="text-muted-foreground shrink-0">Gas</span>
                            <span className="font-semibold text-foreground text-right whitespace-nowrap">
                              {selectedChain.id === "arc"
                                ? "Sponsored by Arc"
                                : activeDepositQuote?.mode === "hybrid_sponsored"
                                  ? "Sponsored (USDC)"
                                  : activeDepositQuote?.mode === "user_gas"
                                    ? `Paid from ${selectedChain.shortName} Wallet`
                                    : "Wallet or USDC"}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-3">
                            <span className="text-muted-foreground shrink-0">Method</span>
                            <span className="font-semibold text-foreground text-right whitespace-nowrap">
                              Deposit Contract
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-3">
                            <span className="text-muted-foreground shrink-0">Finality</span>
                            <span className="font-semibold text-foreground text-right whitespace-nowrap">
                              Block Confirmations
                            </span>
                          </div>
                        </div>
                      </motion.div>
                    ) : null}
                  </AnimatePresence>
                </div>

                <div className="pt-2.5 border-t border-slate-200/80 dark:border-white/10 flex items-center justify-between gap-3">
                  <span className="font-bold text-slate-900 dark:text-white text-[14px] shrink-0">
                    Added to Balance
                  </span>
                  <span className="text-[15px] font-extrabold text-slate-900 dark:text-white tracking-tight text-right whitespace-nowrap fazer-num">
                    {activeDepositQuote?.mode === "hybrid_sponsored"
                      ? Number(activeDepositQuote.netDepositUsdc).toFixed(2)
                      : numAmount > 0
                        ? numAmount.toFixed(2)
                        : "0.00"}{" "}
                    USDC
                  </span>
                </div>

                {gasBlockedReason ? (
                  <p className="text-[12.5px] font-medium text-destructive">
                    {gasBlockedReason}
                  </p>
                ) : null}
              </div>

              <SpendLimitAlert
                open={isOverDailyLimit}
                action="deposit"
                dailyLimit={spendSettings.dailyLimitStr}
                remaining={spendSettings.remainingStr}
                amount={amount}
                onCancel={() => setAmount("")}
              />

              {/* Action Button: Fazer Pill */}
              <div ref={actionButtonRef} className="flex justify-center pt-2">
                {(() => {
                  const isLimitActionable =
                    isDepositDisabled &&
                    !isPreparingQuote &&
                    disabledLabel === "Exceeds daily limit";
                  return (
                    <button
                      type="button"
                      disabled={isDepositDisabled && !isLimitActionable}
                      onClick={
                        isLimitActionable
                          ? () => openQuickSettings("spending")
                          : handleStartDeposit
                      }
                      className={cn(
                        "h-11 px-9 min-w-[170px] rounded-full text-[14px] font-semibold tracking-tight transition-all select-none flex items-center justify-center gap-2",
                        isLimitActionable
                          ? "w-full sm:w-auto bg-slate-100 dark:bg-slate-800/60 text-slate-400 dark:text-slate-500 hover:bg-slate-200/80 dark:hover:bg-slate-800 hover:text-slate-600 dark:hover:text-slate-300 border border-slate-200/60 dark:border-white/5 cursor-pointer active:scale-95"
                          : isDepositDisabled
                            ? "w-full sm:w-auto bg-slate-100 dark:bg-slate-800/60 text-slate-400 dark:text-slate-500 cursor-not-allowed border border-slate-200/60 dark:border-white/5"
                            : "w-full sm:w-auto bg-theme-btn text-white shadow-none hover:brightness-110 active:scale-95 cursor-pointer",
                      )}
                    >
                      {isPreparingQuote ? (
                        <>
                          <RotateCw className="size-4 animate-spin" />
                          <span>Preparing...</span>
                        </>
                      ) : isDepositDisabled ? (
                        disabledLabel
                      ) : (
                        "Deposit USDC"
                      )}
                    </button>
                  );
                })()}
              </div>
        </motion.div>
        ) : null}
        </AnimatePresence>
      </div>

      {/* Executing Deposit Status Card: Slides open smoothly directly below the shrunken Deposit Card */}
      <AnimatePresence
        initial={false}
        onExitComplete={() => {
          const scroller = formCardRef.current?.closest(".overflow-y-auto");
          if (showDetailsAndAction) {
            formCardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
            setTimeout(() => setLockedMinHeight(null), 380);
          } else if (scroller) {
            scroller.scrollTo({ top: 0, behavior: "smooth" });
            setTimeout(() => setLockedMinHeight(null), 380);
          } else {
            setLockedMinHeight(null);
          }
        }}
      >
        {showProgressCard && activeDeposit ? (
          <motion.div
            key="gateway-deposit-progress"
            initial={{ opacity: 0, height: 0 }}
            animate={{
              opacity: 1,
              height: "auto",
              transition: { duration: 0.42, ease: [0.16, 1, 0.3, 1] },
            }}
            exit={{
              opacity: 0,
              height: 0,
              transition: { duration: 0.48, ease: [0.16, 1, 0.3, 1] },
            }}
            className="overflow-hidden space-y-3"
          >
            {activeDeposit.isCompleted ? (
              <div className="rounded-[28px] bg-card border border-border/80 shadow-sm p-5 sm:p-6">
                <FazerReceiptCard
                  showHeader={false}
                  title="Deposit Confirmed"
                  subtitle={`${activeDeposit.amount} ${activeToken || "USDC"} deposited from ${activeDeposit.sourceChain.name}`}
                  network={{ name: activeDeposit.sourceChain.name, icon: activeDeposit.sourceChain.icon }}
                  txHash={{ hash: activeDeposit.txHash || null, explorerUrl: activeDeposit.txHash ? explorerTxUrl(activeDeposit.sourceChain.id as CctpChainId, activeDeposit.txHash) : null, pendingLabel: `Confirming on ${activeDeposit.sourceChain.name}...` }}
                  expandedRows={[
                    { label: "Amount Deposited", value: `${activeDeposit.amount} ${activeToken || "USDC"}` },
                    { label: "Source Chain", value: activeDeposit.sourceChain.name },
                    { label: "Timestamp", value: new Date(activeDeposit.startTime).toLocaleString() },
                    { label: "Reference ID", value: activeDeposit.id, copyValue: activeDeposit.id, mono: true },
                  ]}
                  onDone={() => {
                    if (wrapperRef.current) setLockedMinHeight(wrapperRef.current.getBoundingClientRect().height);
                    handleResetDeposit();
                    setSelectedChain(null);
                    setSelectedToken(null);
                    setAmount("");
                  }}
                  secondaryAction={{
                    label: "Mint on Another Chain",
                    onClick: () => {
                      const depAmount = activeDeposit.amount;
                      const depToken = activeToken || "USDC";
                      handleResetDeposit();
                      setSelectedChain(null);
                      setSelectedToken(null);
                      setAmount("");
                      onMintOnAnotherChain?.(depAmount, depToken);
                    },
                  }}
                />
              </div>
            ) : (
              <>
            <div className="rounded-[28px] bg-card border border-border/80 shadow-sm p-4 sm:p-5 space-y-3.5 overflow-hidden">
              {/* Header */}
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-border/50">
                <span className="text-[14.5px] font-bold text-foreground truncate">
                  {activeDeposit.isCompleted
                    ? `${activeDeposit.amount} ${activeToken || "USDC"} Deposited on ${activeDeposit.sourceChain.shortName}`
                    : activeDeposit.isFailed
                      ? `${activeDeposit.amount} ${activeToken || "USDC"} Deposit on ${activeDeposit.sourceChain.shortName} Failed`
                      : `${activeDeposit.amount} ${activeToken || "USDC"} on ${activeDeposit.sourceChain.shortName} Deposit in Progress`}
                </span>
                {!activeDeposit.isCompleted && !activeDeposit.isFailed && (
                  <button
                    type="button"
                    onClick={handleResetDeposit}
                    className="text-[11.5px] font-medium text-muted-foreground hover:text-foreground cursor-pointer shrink-0"
                  >
                    Cancel
                  </button>
                )}
              </div>

              {/* 6 Stages List */}
              <div className="space-y-2.5 pt-0.5">
                {[
                  { step: 1, label: "1. Preparing Deposit" },
                  { step: 2, label: "2. Token Approval (USDC Allowance)" },
                  { step: 3, label: `3. Depositing USDC from ${activeDeposit.sourceChain.name}` },
                  { step: 4, label: "4. Waiting for Source Chain Finality" },
                  {
                    step: 5,
                    label: "5. Gateway Balance Indexing",
                    sub: !activeDeposit.isCompleted && activeDeposit.currentStep === 5 ? "In progress..." : null,
                  },
                  { step: 6, label: "6. Deposit Completed" },
                ].map((s) => {
                  const isDone =
                    activeDeposit.isCompleted ||
                    (!activeDeposit.isFailed && activeDeposit.currentStep > s.step) ||
                    (activeDeposit.isFailed && activeDeposit.currentStep > s.step);
                  const isFailedStep = activeDeposit.isFailed && activeDeposit.currentStep === s.step;
                  const isCurrent =
                    !activeDeposit.isCompleted && !activeDeposit.isFailed && activeDeposit.currentStep === s.step;
                  const stepHash =
                    s.step === 2
                      ? activeDeposit.approvalTxHash
                      : s.step === 3
                        ? activeDeposit.txHash
                        : undefined;
                  const stepLinkLabel =
                    s.step === 2 ? "Approve Tx" : s.step === 3 ? "Deposit Tx" : null;
                  const stepExplorerUrl = stepHash
                    ? explorerTxUrl(activeDeposit.sourceChain.id as CctpChainId, stepHash)
                    : null;

                  return (
                    <div
                      key={s.step}
                      className="flex items-center gap-2.5 text-[13px] sm:text-[13.5px] whitespace-nowrap min-w-0"
                    >
                      <div className="size-4.5 rounded-full flex items-center justify-center shrink-0">
                        {isDone ? (
                          <Check className="size-3.5 text-success stroke-[2.5]" />
                        ) : isFailedStep ? (
                          <AlertCircle className="size-3.5 text-destructive stroke-[2.5]" />
                        ) : isCurrent ? (
                          <RotateCw className="size-3.5 animate-spin text-slate-900 dark:text-white stroke-[2.5]" />
                        ) : (
                          <div className="size-3.5 rounded-full border border-slate-300 dark:border-slate-700" />
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-1.5 min-w-0 flex-1 overflow-hidden">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className={cn(
                              "truncate",
                              isDone
                                ? "text-foreground font-medium"
                                : isCurrent
                                  ? "font-bold text-foreground"
                                  : "text-muted-foreground/80 font-normal"
                            )}
                          >
                            {s.label}
                          </span>
                          {stepLinkLabel && stepExplorerUrl ? (
                            <a
                              href={stepExplorerUrl}
                              target="_blank"
                              rel="noreferrer"
                              className={cn(
                                "inline-flex items-center gap-0.5 text-[11.5px] font-medium shrink-0 hover:underline",
                                s.step === 3
                                  ? "text-success"
                                  : "text-muted-foreground hover:text-foreground"
                              )}
                            >
                              {stepLinkLabel}
                              <ArrowUpRight className="size-3" />
                            </a>
                          ) : null}
                        </div>
                        {s.sub ? (
                          <span className="text-[11px] shrink-0 text-[#0284c7] dark:text-[#38bdf8] font-medium animate-pulse">
                            {s.sub}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Status & Amount Footer: Single clean row with equal font sizes */}
              <div className="pt-3 border-t fazer-hairline flex items-center justify-between gap-3 text-[13.5px]">
                {/* Left side: Status */}
                <div className="flex items-center gap-1.5 font-medium text-foreground">
                  <span className="text-muted-foreground text-[13px] font-medium">Status :</span>
                  {activeDeposit.isCompleted ? (
                    <span className="font-bold text-success inline-flex items-center gap-1 text-[13.5px]">
                      <Check className="size-3.5 stroke-[2.5]" /> Completed
                    </span>
                  ) : activeDeposit.isFailed ? (
                    <span className="font-bold text-destructive inline-flex items-center gap-1 text-[13.5px]">
                      <AlertCircle className="size-3.5 stroke-[2.5]" /> Failed
                    </span>
                  ) : (
                    <span className="font-bold text-[#0284c7] dark:text-[#38bdf8] inline-flex items-center gap-1.5 text-[13.5px]">
                      <RotateCw className="size-3.5 animate-spin stroke-[2.2]" />
                      In Progress...
                    </span>
                  )}
                </div>

                {/* Right side: Amount (equal font size and bold weight matching Status) */}
                <span className="font-bold text-foreground text-[13.5px] tracking-tight">
                  {activeDeposit.amount} {activeToken || "USDC"}
                </span>
              </div>

              {activeDeposit.isFailed && activeDeposit.errorMessage ? (
                <p className="text-[12.5px] font-medium text-destructive break-words">
                  {activeDeposit.errorMessage}
                </p>
              ) : null}
            </div>

            {activeDeposit.isFailed ? (
              <div className="pt-1 pb-2 flex justify-center">
                <button
                  type="button"
                  onClick={handleResetDeposit}
                  className="px-8 h-10 rounded-full bg-theme-btn text-white font-semibold text-[13.5px] shadow-sm hover:opacity-90 active:scale-95 transition-all cursor-pointer"
                >
                  Try Again
                </button>
              </div>
            ) : null}
              </>
            )}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
