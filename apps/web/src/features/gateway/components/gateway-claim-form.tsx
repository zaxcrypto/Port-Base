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
  Wallet,
  Globe,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
} from "lucide-react";
import { explorerTxUrl, type CctpChainId } from "@/lib/cctp-chains";
import { parseUsdc } from "@/lib/chain";
import { networkModeHeaders, useNetworkMode } from "@/lib/network-mode-client";
import { useSpendSettings } from "@/lib/use-spend-settings";
import { useQuickSettings } from "@/components/quick-settings-drawer";
import { NumericKeypad, computePercentageAmount } from "@/components/numeric-keypad";
import { SpendLimitAlert } from "@/components/spend-limit-alert";
import { toast } from "@/components/dynamic-island-toast";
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

interface GatewayClaimFormProps {
  isDrawer?: boolean;
  initialAmount?: string | null;
  initialToken?: "USDC" | "EURC" | null;
}

export function GatewayClaimForm({
  isDrawer = false,
  initialAmount,
  initialToken,
}: GatewayClaimFormProps = {}) {
  const { depositorAddress, availableBalance, maxMintableBalance, activeClaim, startClaim, resetClaim } = useGateway();
  const [networkMode] = useNetworkMode();

  // Default to null so neither chain nor token is pre-selected, unless prefilled
  const [selectedDestChain, setSelectedDestChain] = useState<GatewayChain | null>(null);
  const [selectedToken, setSelectedToken] = useState<"USDC" | "EURC" | null>(initialToken || null);
  const [amount, setAmount] = useState<string>(initialAmount || "");
  const [isChainPickerOpen, setIsChainPickerOpen] = useState(false);
  const [isTokenPickerOpen, setIsTokenPickerOpen] = useState(false);
  const [isExternalWallet, setIsExternalWallet] = useState(false);
  const [externalAddress, setExternalAddress] = useState("");
  const [useForwarding, setUseForwarding] = useState(true);
  const [showFeeDetails, setShowFeeDetails] = useState(false);
  // Two-step wizard: "entry" (destination/token + amount + keypad + Preview) -> "review" (details + Claim).
  const [step, setStep] = useState<"entry" | "review">("entry");

  const wrapperRef = useRef<HTMLDivElement>(null);
  const formCardRef = useRef<HTMLDivElement>(null);
  const actionButtonRef = useRef<HTMLDivElement>(null);
  const [lockedMinHeight, setLockedMinHeight] = useState<number | null>(null);

  const isClaimActiveOrDone = Boolean(
    activeClaim && (activeClaim.isActive || activeClaim.isCompleted || activeClaim.isFailed)
  );
  const isExecuting = Boolean(activeClaim?.isActive);

  // Derive active destination chain & token so when activeClaim is present or reloaded, UI never falls back to "Select destination" or "Select token"
  const activeDestChain = selectedDestChain || (activeClaim ? activeClaim.destChain : null);
  const activeToken = selectedToken || (activeClaim ? (activeClaim.token || "USDC") : null);

  const displayAmount = activeClaim ? activeClaim.amount : amount;
  const typography = getAmountTypography((displayAmount || "0").length);

  const maxClickableAmount = maxMintableBalance > 0 ? maxMintableBalance : availableBalance;
  const maxClickableStr = computePercentageAmount(maxClickableAmount, 1);

  const numAmount = parseFloat(amount) || 0;
  const isInsufficientBalance = Boolean(selectedToken && numAmount > availableBalance);
  const hasAmountError = Boolean(!isClaimActiveOrDone && selectedToken && numAmount > 0 && isInsufficientBalance);

  const isSolana = selectedDestChain?.id === "solana";

  // Validate address (EVM vs Solana Base58) if external wallet is checked
  const isValidAddress = isSolana
    ? /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(externalAddress.trim())
    : /^0x[a-fA-F0-9]{40}$/.test(externalAddress.trim());
  const hasAddressError = isExternalWallet && externalAddress.trim().length > 0 && !isValidAddress;
  const isAddressMissing = isExternalWallet && !isValidAddress;
  const addressPlaceholder = isSolana ? "Enter Your Solana Address..." : "Enter Your Address (0x...)";

  // Live fee quote from backend (/api/gateway/quote): Arc = 0% + 0 gas, other chains = 0.05% + gas
  const [liveQuote, setLiveQuote] = useState<{
    key: string;
    totalFazerFeeUsdc: string;
    receiveUsdc: string;
  } | null>(null);
  const [resolvedQuoteKey, setResolvedQuoteKey] = useState<string | null>(null);

  const { openQuickSettings } = useQuickSettings();
  const spendSettings = useSpendSettings();
  const claimLimitsApply = Boolean(isExternalWallet || spendSettings.applyLimitsInternal);
  const parsedAmountUnits =
    amount && /^\d+(\.\d{1,6})?$/.test(amount) ? parseUsdc(amount) : 0n;
  const isOverDailyLimit = Boolean(
    claimLimitsApply &&
      spendSettings.loaded &&
      parsedAmountUnits > 0n &&
      parsedAmountUnits > spendSettings.remainingUnits,
  );

  const quoteKey = selectedDestChain && numAmount > 0 ? `${networkMode}:${selectedDestChain.id}:${amount}` : null;

  useEffect(() => {
    if (!selectedDestChain || numAmount <= 0 || !quoteKey || selectedDestChain.id === "arc" || isOverDailyLimit) {
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const res = await fetch(
            `/api/gateway/quote?dest=${encodeURIComponent(selectedDestChain.id)}&amount=${encodeURIComponent(amount)}`,
            { cache: "no-store", signal: controller.signal, headers: networkModeHeaders(undefined, networkMode) }
          );
          if (!res.ok || controller.signal.aborted) return;
          const q = (await res.json()) as { totalFazerFeeUsdc?: string; receiveUsdc?: string };
          if (!controller.signal.aborted && q.totalFazerFeeUsdc && q.receiveUsdc) {
            setLiveQuote({ key: quoteKey, totalFazerFeeUsdc: q.totalFazerFeeUsdc, receiveUsdc: q.receiveUsdc });
          }
        } catch {
          // keep fallback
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
  }, [selectedDestChain, amount, numAmount, quoteKey, isOverDailyLimit, networkMode]);

  const activeQuote = quoteKey && liveQuote?.key === quoteKey ? liveQuote : null;
  const isPreparingQuote = Boolean(
    !isOverDailyLimit &&
    selectedDestChain &&
    selectedDestChain.id !== "arc" &&
    quoteKey &&
    resolvedQuoteKey !== quoteKey &&
    !activeQuote,
  );
  const forwardingFee =
    selectedDestChain?.id === "arc"
      ? 0.0
      : activeQuote
        ? Number(activeQuote.totalFazerFeeUsdc) || 0
        : +(numAmount * 0.0005).toFixed(4);
  const receiveAmount =
    selectedDestChain?.id === "arc"
      ? (numAmount > 0 ? numAmount.toFixed(2) : "0.00")
      : activeQuote
        ? Number(activeQuote.receiveUsdc).toFixed(2)
        : numAmount > 0
          ? Math.max(0, numAmount - forwardingFee).toFixed(2)
          : "0.00";

  let disabledLabel = "Enter an amount";
  if (!selectedDestChain) {
    disabledLabel = "Select destination";
  } else if (!selectedToken) {
    disabledLabel = "Select a token";
  } else if (!amount || numAmount <= 0) {
    disabledLabel = "Enter an amount";
  } else if (isInsufficientBalance) {
    disabledLabel = "Insufficient Gateway balance";
  } else if (isOverDailyLimit) {
    disabledLabel = "Exceeds daily limit";
  } else if (isAddressMissing) {
    disabledLabel = isSolana ? "Enter valid Solana address" : "Enter valid EVM address";
  }

  const isClaimDisabled =
    !selectedDestChain ||
    !selectedToken ||
    numAmount <= 0 ||
    isInsufficientBalance ||
    isOverDailyLimit ||
    isAddressMissing ||
    isPreparingQuote ||
    isExecuting;

  // Details box & button show immediately once chain, token, and valid amount (> 0) are entered
  // (never gate visibility on live /api/gateway/quote so switching chains or slow RPC never leaves the form stuck)
  const showDetailsAndAction = Boolean(
    selectedDestChain &&
    selectedToken &&
    numAmount > 0 &&
    !isInsufficientBalance &&
    !isChainPickerOpen &&
    !isTokenPickerOpen
  );

  // Preview CTA (Step 1) unlocks on input validity only; external-wallet address,
  // quote state, and forwarding options are reviewed on Step 2.
  let previewLabel = "Enter an amount";
  if (!selectedDestChain) {
    previewLabel = "Select destination";
  } else if (!selectedToken) {
    previewLabel = "Select a token";
  } else if (!amount || numAmount <= 0) {
    previewLabel = "Enter an amount";
  } else if (isInsufficientBalance) {
    previewLabel = "Insufficient Gateway balance";
  } else if (isOverDailyLimit) {
    previewLabel = "Exceeds daily limit";
  } else {
    previewLabel = "Preview";
  }
  const isPreviewDisabled =
    !selectedDestChain ||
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

  const handleResetClaim = () => {
    resetClaim();
    setStep("entry");
  };

  // Desktop Enter on Step 1 -> Preview (mirrors CTA tap)
  useEffect(() => {
    if (step !== "entry" || isClaimActiveOrDone) return;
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
    if (showDetailsAndAction && !isClaimActiveOrDone) {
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
  }, [showDetailsAndAction, isClaimActiveOrDone]);

  useEffect(() => {
    if (isExternalWallet || showFeeDetails) {
      const t = setTimeout(() => {
        actionButtonRef.current?.scrollIntoView({
          behavior: "smooth",
          block: "end",
        });
      }, 150);
      return () => clearTimeout(t);
    }
  }, [isExternalWallet, showFeeDetails]);

  const handleStartClaim = () => {
    if (isClaimDisabled || !selectedDestChain) return;
    const recipient = isExternalWallet ? externalAddress.trim() : (depositorAddress || "");
    if (!recipient) return;
    startClaim({
      destChain: selectedDestChain,
      amount: amount || "0",
      token: selectedToken || "USDC",
      receiveAmount,
      recipientAddress: recipient,
      isExternalWallet,
      useForwarding: isSolana ? false : useForwarding,
    });
  };

  const showProgressCard = Boolean((isClaimActiveOrDone || activeClaim?.isFailed) && activeClaim);

  return (
    <div
      ref={wrapperRef}
      style={lockedMinHeight ? { minHeight: `${lockedMinHeight}px` } : undefined}
      className="w-full space-y-4"
    >
      {/* Claim Form Card: Shrinks smoothly to compact Amount + Chain + Token during execution (Bridge UI style).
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
        {isClaimActiveOrDone || step === "entry" ? (
        <motion.div
          key="gateway-claim-entry"
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: "auto" }}
          exit={{ opacity: 0, height: 0 }}
          transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
          className={isChainPickerOpen || isTokenPickerOpen ? "" : "overflow-hidden"}
        >
        <>
        {/* 1. Claim Amount Display (driven by built-in NumericKeypad, zero native OS keyboard disruption) */}
        <div
          className={cn(
            "flex flex-col items-center justify-center pt-1 pb-1 select-none transition-all duration-300",
            isClaimActiveOrDone ? "min-h-[56px]" : "min-h-[76px]"
          )}
        >
          <div
            role="status"
            aria-label="Claim amount"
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
            {!isClaimActiveOrDone && selectedDestChain && selectedToken && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                transition={{ duration: 0.25 }}
                className="overflow-hidden w-full flex justify-center mt-3"
              >
                {hasAmountError ? (
                  <div className="flex items-center gap-1.5 text-[12px] font-medium text-destructive">
                    <AlertCircle className="size-3.5 shrink-0 fill-destructive text-white dark:text-slate-900" />
                    <span>Available Gateway Balance: {availableBalance.toFixed(2)} {selectedToken}</span>
                    <button
                      type="button"
                      onClick={() => setAmount(maxClickableStr)}
                      className="ml-1 px-2.5 py-0.5 rounded-full bg-slate-100 dark:bg-white/10 text-destructive text-[11px] font-bold hover:bg-slate-200/80 dark:hover:bg-white/15 transition-colors cursor-pointer"
                    >
                      Max
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <div className="px-3.5 py-1 rounded-full bg-slate-100 dark:bg-secondary/60 border border-slate-200/60 dark:border-white/5 text-[12px] font-medium text-muted-foreground whitespace-nowrap">
                      Balance: {availableBalance.toFixed(2)} {selectedToken}
                    </div>
                    <button
                      type="button"
                      onClick={() => setAmount(maxClickableStr)}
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

        {/* 2. Destination Chain & Token Selector: Balanced 2-Pill Row (No external labels) */}
        <div className="relative grid grid-cols-2 gap-2.5 mt-4 pt-4 border-t fazer-hairline">
          {/* Chain Selector Pill */}
          <button
            type="button"
            disabled={isClaimActiveOrDone}
            onClick={() => {
              if (isClaimActiveOrDone) return;
              setIsChainPickerOpen(!isChainPickerOpen);
              setIsTokenPickerOpen(false);
            }}
            className={cn(
              "w-full h-11 px-3.5 rounded-full border flex items-center justify-between gap-2 transition-all cursor-pointer",
              isClaimActiveOrDone ? "cursor-default opacity-85" : "cursor-pointer",
              isChainPickerOpen
                ? "border-foreground/80 dark:border-white/80 bg-slate-100 dark:bg-slate-800 ring-2 ring-foreground/15 dark:ring-white/20"
                : "border-border/80 bg-slate-50 dark:bg-secondary hover:bg-slate-100 dark:hover:bg-accent"
            )}
          >
            <div className="flex items-center gap-2 min-w-0">
              {activeDestChain ? (
                <>
                  <Image
                    src={activeDestChain.icon}
                    alt={activeDestChain.name}
                    width={20}
                    height={20}
                    className="size-5 rounded-full shrink-0"
                  />
                  <span className="text-[13.5px] font-semibold text-foreground truncate">
                    {activeDestChain.shortName}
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
            disabled={isClaimActiveOrDone}
            onClick={() => {
              if (isClaimActiveOrDone) return;
              setIsTokenPickerOpen(!isTokenPickerOpen);
              setIsChainPickerOpen(false);
            }}
            className={cn(
              "w-full h-11 px-3.5 rounded-full border flex items-center justify-between gap-2 transition-all cursor-pointer",
              isClaimActiveOrDone ? "cursor-default opacity-85" : "cursor-pointer",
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
                  const isSelected = selectedDestChain?.id === c.id;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => {
                        setSelectedDestChain(c);
                        setIsChainPickerOpen(false);
                      }}
                      className={cn(
                        "w-full flex items-center justify-between p-2 rounded-2xl transition-colors cursor-pointer",
                        isSelected
                          ? "bg-slate-100/90 dark:bg-slate-800"
                          : "hover:bg-muted/70"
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

                      {isSelected ? (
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

        {/* Built-in Numeric Keypad + Preview CTA, collapses in place while a claim runs so
            the compact card settles without snapping (matches the Bridge/Send sheets). */}
        <AnimatePresence initial={false}>
        {!isClaimActiveOrDone && step === "entry" ? (
        <motion.div
          key="gateway-claim-controls"
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: "auto" }}
          exit={{ opacity: 0, height: 0 }}
          transition={{ duration: 0.26, ease: [0.16, 1, 0.3, 1] }}
          className="overflow-hidden"
        >
          <NumericKeypad
            value={amount}
            onChange={setAmount}
            balance={maxClickableAmount}
            showPercentages={Boolean(selectedDestChain && selectedToken)}
            disabled={isClaimActiveOrDone}
            keyboardActive={!isClaimActiveOrDone && !isChainPickerOpen && !isTokenPickerOpen}
            compact
            className="mt-3"
          />
              <SpendLimitAlert
                open={isOverDailyLimit}
                action="mint"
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
        ) : step === "review" && selectedDestChain ? (
        <motion.div
          key="gateway-claim-review"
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
              Review Claim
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
                  <span>Gateway Balance</span>
                  <ArrowRight className="size-3.5 text-muted-foreground" />
                  <span className="inline-flex items-center gap-1.5">
                    <Image
                      src={selectedDestChain.icon}
                      alt={selectedDestChain.name}
                      width={18}
                      height={18}
                      className="size-4.5 rounded-full"
                    />
                    {selectedDestChain.shortName}
                  </span>
                </div>
              </div>

              {/* Recipient Destination Container */}
              <div className="p-3.5 rounded-2xl bg-muted/40 border border-border/70 text-[13px]">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Wallet className="size-4 text-muted-foreground" />
                    <span className="font-semibold text-foreground text-[13.5px]">
                      Claim to External Wallet
                    </span>
                  </div>

                  <button
                    type="button"
                    disabled={isOverDailyLimit && (!isExternalWallet || spendSettings.applyLimitsInternal)}
                    onClick={() => setIsExternalWallet(!isExternalWallet)}
                    className={cn(
                      "relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none",
                      isOverDailyLimit && (!isExternalWallet || spendSettings.applyLimitsInternal)
                        ? "cursor-not-allowed opacity-55"
                        : "cursor-pointer",
                      isExternalWallet ? "bg-primary" : "bg-slate-300 dark:bg-slate-700"
                    )}
                    role="switch"
                    aria-checked={isExternalWallet}
                  >
                    <span
                      className={cn(
                        "pointer-events-none inline-block size-5 transform rounded-full bg-white shadow-md ring-0 transition duration-200 ease-in-out",
                        isExternalWallet ? "translate-x-5" : "translate-x-0"
                      )}
                    />
                  </button>
                </div>

                {isExternalWallet ? (
                  <div className="space-y-1.5 pt-3 mt-3 border-t fazer-hairline animate-in fade-in duration-150">
                    <input
                      type="text"
                      value={externalAddress}
                      onChange={(e) => setExternalAddress(e.target.value)}
                      placeholder={addressPlaceholder}
                      className={cn(
                        "w-full h-10 px-3.5 rounded-xl bg-card border text-xs font-sans text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2",
                        hasAddressError
                          ? "border-destructive ring-destructive/20"
                          : "border-border/80 focus:ring-primary/20"
                      )}
                    />
                    {hasAddressError ? (
                      <span className="text-[11px] text-destructive font-medium block">
                        {isSolana
                          ? "Must be a valid Solana Base58 address (32-44 characters)"
                          : "Must be a valid 42-character EVM hex address (0x...)"}
                      </span>
                    ) : (
                      <span className="text-[11px] text-muted-foreground block">
                        Direct Mint will bind this address to your Gateway burn intent.
                      </span>
                    )}
                  </div>
                ) : null}
              </div>

              {/* Fee Details Card, every row strictly single-line */}
              <div className="rounded-[24px] bg-muted/60 dark:bg-card/60 border border-border/80 dark:border-border p-4 space-y-3 text-[13px] overflow-hidden">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[#64748b] dark:text-slate-400 font-medium shrink-0">
                    Destination
                  </span>
                  <span className="font-bold text-slate-900 dark:text-white text-right whitespace-nowrap">
                    {selectedDestChain.name}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-3">
                  <span className="text-[#64748b] dark:text-slate-400 font-medium shrink-0">
                    Execution Mode
                  </span>
                  <button
                    type="button"
                    disabled={isSolana}
                    onClick={() => setUseForwarding(!useForwarding)}
                    className={cn(
                      "flex items-center font-bold text-slate-900 dark:text-white px-2 py-0.5 rounded-full transition-colors whitespace-nowrap shrink-0",
                      isSolana ? "cursor-default" : "hover:bg-muted/80 cursor-pointer",
                    )}
                    title={isSolana ? "Executed directly via Fazer Solana Relayer" : "Click to toggle Direct Mint vs Forwarding Service"}
                  >
                    <span>{!isSolana && useForwarding ? "Forwarding" : "Direct Mint"}</span>
                  </button>
                </div>

                <div className="flex items-center justify-between gap-3">
                  <span className="text-[#64748b] dark:text-slate-400 font-medium shrink-0">
                    Transfer Fee
                  </span>
                  <span className="font-bold text-success text-right whitespace-nowrap fazer-num">
                    0.00 USDC
                  </span>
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
                            <span className="text-muted-foreground shrink-0">Forwarding Fee</span>
                            <span className="font-semibold text-foreground text-right whitespace-nowrap fazer-num">
                              {forwardingFee > 0 ? `${forwardingFee.toFixed(2)} USDC` : "Sponsored"}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-3">
                            <span className="text-muted-foreground shrink-0">Burn Intent</span>
                            <span className="font-semibold text-foreground text-right whitespace-nowrap">
                              EIP-712 Signature
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-3">
                            <span className="text-muted-foreground shrink-0">Attestation</span>
                            <span className="font-semibold text-foreground text-right whitespace-nowrap">
                              Circle API
                            </span>
                          </div>
                        </div>
                      </motion.div>
                    ) : null}
                  </AnimatePresence>
                </div>

                <div className="pt-2.5 border-t border-slate-200/80 dark:border-white/10 flex items-center justify-between gap-3">
                  <span className="font-bold text-slate-900 dark:text-white text-[14px] shrink-0">
                    You&apos;ll receive
                  </span>
                  <span className="text-[15px] font-extrabold text-slate-900 dark:text-white tracking-tight text-right whitespace-nowrap fazer-num">
                    {receiveAmount} USDC
                  </span>
                </div>
              </div>

              <SpendLimitAlert
                open={isOverDailyLimit}
                action="mint"
                dailyLimit={spendSettings.dailyLimitStr}
                remaining={spendSettings.remainingStr}
                amount={amount}
                onCancel={() => setAmount("")}
              />

              {/* Action Button: Fazer Pill */}
              <div ref={actionButtonRef} className="flex justify-center pt-2">
                {(() => {
                  const isLimitActionable =
                    isClaimDisabled &&
                    !isPreparingQuote &&
                    disabledLabel === "Exceeds daily limit";
                  return (
                    <button
                      type="button"
                      disabled={isClaimDisabled && !isLimitActionable}
                      onClick={
                        isLimitActionable
                          ? () => openQuickSettings("spending")
                          : handleStartClaim
                      }
                      className={cn(
                        "h-11 px-9 min-w-[170px] rounded-full text-[14px] font-semibold tracking-tight transition-all select-none flex items-center justify-center gap-2",
                        isLimitActionable
                          ? "w-full sm:w-auto bg-slate-100 dark:bg-slate-800/60 text-slate-400 dark:text-slate-500 hover:bg-slate-200/80 dark:hover:bg-slate-800 hover:text-slate-600 dark:hover:text-slate-300 border border-slate-200/60 dark:border-white/5 cursor-pointer active:scale-95"
                          : isClaimDisabled
                            ? "w-full sm:w-auto bg-slate-100 dark:bg-slate-800/60 text-slate-400 dark:text-slate-500 cursor-not-allowed border border-slate-200/60 dark:border-white/5"
                            : "w-full sm:w-auto bg-theme-btn text-white shadow-none hover:brightness-110 active:scale-95 cursor-pointer",
                      )}
                    >
                      {isPreparingQuote ? (
                        <>
                          <RotateCw className="size-4 animate-spin" />
                          <span>Preparing...</span>
                        </>
                      ) : isClaimDisabled ? (
                        disabledLabel
                      ) : (
                        "Claim USDC"
                      )}
                    </button>
                  );
                })()}
              </div>
        </motion.div>
        ) : null}
        </AnimatePresence>
      </div>

      {/* Executing Claim Status Card: Slides open smoothly directly below the shrunken Claim Card */}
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
        {showProgressCard && activeClaim ? (
          <motion.div
            key="gateway-claim-progress"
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
            {activeClaim.isCompleted && Boolean(activeClaim.txHash) ? (
              <div className="rounded-[28px] bg-card border border-border/80 shadow-sm p-5 sm:p-6">
                <FazerReceiptCard
                  showHeader={false}
                  title="Mint Confirmed"
                  subtitle={`${activeClaim.receiveAmount} ${activeToken || "USDC"} minted on ${activeClaim.destChain.name}`}
                  network={{ name: activeClaim.destChain.name, icon: activeClaim.destChain.icon }}
                  txHash={{ hash: activeClaim.txHash || null, explorerUrl: activeClaim.txHash ? explorerTxUrl(activeClaim.destChain.id as CctpChainId, activeClaim.txHash) : null, pendingLabel: `Confirming on ${activeClaim.destChain.name}...` }}
                  expandedRows={[
                    { label: "Recipient Received", value: `${activeClaim.receiveAmount} ${activeToken || "USDC"}` },
                    { label: "Destination Chain", value: activeClaim.destChain.name },
                    { label: "Timestamp", value: new Date(activeClaim.startTime).toLocaleString() },
                    { label: "Reference ID", value: activeClaim.id, copyValue: activeClaim.id, mono: true },
                  ]}
                  onDone={() => {
                    if (wrapperRef.current) setLockedMinHeight(wrapperRef.current.getBoundingClientRect().height);
                    handleResetClaim();
                    setSelectedDestChain(null);
                    setSelectedToken(null);
                    setAmount("");
                  }}
                />
              </div>
            ) : (
              <>
            <div className="rounded-[28px] bg-card border border-border/80 shadow-sm p-4 sm:p-5 space-y-3.5 overflow-hidden">
              {/* Header */}
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-border/50">
                <span className="text-[14.5px] font-bold text-foreground truncate">
                  {activeClaim.isCompleted
                    ? `${activeClaim.receiveAmount} ${activeToken || "USDC"} Minted on ${activeClaim.destChain.shortName}`
                    : activeClaim.isFailed
                      ? `${activeClaim.receiveAmount} ${activeToken || "USDC"} Mint on ${activeClaim.destChain.shortName} Failed`
                      : `${activeClaim.receiveAmount} ${activeToken || "USDC"} on ${activeClaim.destChain.shortName} Mint in Progress`}
                </span>
                {!activeClaim.isCompleted && !activeClaim.isFailed && (
                  <button
                    type="button"
                    onClick={handleResetClaim}
                    className="text-[11.5px] font-medium text-muted-foreground hover:text-foreground cursor-pointer shrink-0"
                  >
                    Cancel
                  </button>
                )}
              </div>

              {/* 5 Stages List */}
              <div className="space-y-2.5 pt-0.5">
                {[
                  { step: 1, label: "1. Preparing Mint" },
                  { step: 2, label: "2. Signing Burn Intent (EIP-712)" },
                  { step: 3, label: "3. Requesting Gateway Attestation" },
                  {
                    step: 4,
                    label: activeClaim.useForwarding
                      ? `4. Forwarding Mint to ${activeClaim.destChain.name}`
                      : `4. Executing gatewayMint() on ${activeClaim.destChain.name}`,
                  },
                  { step: 5, label: "5. Claim Completed" },
                ].map((s) => {
                  const isDone =
                    activeClaim.isCompleted ||
                    activeClaim.currentStep > s.step;
                  const isFailedStep = activeClaim.isFailed && activeClaim.currentStep === s.step;
                  const isCurrent =
                    !activeClaim.isCompleted && !activeClaim.isFailed && activeClaim.currentStep === s.step;
                  const stepHash =
                    s.step === 2
                      ? activeClaim.delegateTxHash
                      : s.step === 4
                        ? activeClaim.txHash
                        : undefined;
                  const stepLinkLabel =
                    s.step === 2 ? "Delegate Tx" : s.step === 4 ? "Mint Tx" : null;
                  const stepExplorerUrl = stepHash
                    ? explorerTxUrl(activeClaim.destChain.id as CctpChainId, stepHash)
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
                                s.step === 4
                                  ? "text-success"
                                  : "text-muted-foreground hover:text-foreground"
                              )}
                            >
                              {stepLinkLabel}
                              <ArrowUpRight className="size-3" />
                            </a>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Destination Details & Status Footer */}
              <div className="pt-3 border-t fazer-hairline space-y-2">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>Recipient:</span>
                  {activeClaim.destChain.id === "solana" &&
                  !activeClaim.isExternalWallet &&
                  activeClaim.recipientAddress.startsWith("0x") ? (
                    <span className="font-sans text-foreground font-semibold">
                      Fazer Solana Wallet
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard
                          .writeText(activeClaim.recipientAddress)
                          .then(() => toast.success("Address copied"))
                          .catch(() => toast.error("Failed to copy address"));
                      }}
                      title="Copy address"
                      className="font-sans fazer-num text-foreground font-semibold hover:opacity-75 active:scale-98 transition-all cursor-pointer select-none"
                    >
                      {activeClaim.recipientAddress.slice(0, 8)}...{activeClaim.recipientAddress.slice(-6)}
                      {activeClaim.isExternalWallet ? " (External)" : " (Fazer)"}
                    </button>
                  )}
                </div>

                <div className="flex items-center justify-between gap-3 text-[13.5px] pt-1">
                  {/* Left side: Status */}
                  <div className="flex items-center gap-1.5 font-medium text-foreground">
                    <span className="text-muted-foreground text-[13px] font-medium">Status :</span>
                    {activeClaim.isCompleted && Boolean(activeClaim.txHash) ? (
                      <span className="font-bold text-success inline-flex items-center gap-1 text-[13.5px]">
                        <Check className="size-3.5 stroke-[2.5]" /> Completed
                      </span>
                    ) : activeClaim.isFailed ? (
                      <span className="font-bold text-destructive inline-flex items-center gap-1 text-[13.5px]">
                        <AlertCircle className="size-3.5 stroke-[2.5]" /> Failed
                      </span>
                    ) : (
                      <span className="font-bold text-[#0284c7] dark:text-[#38bdf8] inline-flex items-center gap-1.5 text-[13.5px]">
                        <RotateCw className="size-3.5 animate-spin stroke-[2.2]" /> In Progress...
                      </span>
                    )}
                  </div>

                  {/* Right side: Amount (equal font size and bold weight matching Status) */}
                  <span className="font-bold text-foreground text-[13.5px] tracking-tight">
                    {activeClaim.receiveAmount} {activeToken || "USDC"}
                  </span>
                </div>
              </div>

              {activeClaim.isFailed && activeClaim.errorMessage ? (
                <p className="text-[12.5px] font-medium text-destructive break-words">
                  {activeClaim.errorMessage}
                </p>
              ) : null}
            </div>

            {activeClaim.isFailed ? (
              <div className="pt-1 pb-2 flex justify-center">
                <button
                  type="button"
                  onClick={handleResetClaim}
                  className="px-9 h-10 min-w-[130px] rounded-full bg-theme-btn text-white font-semibold text-[14px] shadow-sm hover:opacity-90 active:scale-95 transition-all cursor-pointer flex items-center justify-center select-none"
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
