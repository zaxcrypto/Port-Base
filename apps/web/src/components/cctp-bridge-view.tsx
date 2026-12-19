"use client";

import { motion, AnimatePresence } from "motion/react";
import Image from "next/image";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  Clock,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  RotateCw,
  Plus,
  Check,
  X,
  Globe,
  AlertCircle,
  Copy,
  Lock,
} from "lucide-react";
import { zeroAddress } from "viem";
import { FazerReceiptCard } from "@/components/fazer-receipt";
import { useQuickSettings } from "@/components/quick-settings-drawer";
import { NumericKeypad, computePercentageAmount } from "@/components/numeric-keypad";
import { SpendLimitAlert } from "@/components/spend-limit-alert";
import { OutboundCooldownBanner, useOutboundCooldown } from "@/components/outbound-cooldown-banner";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { useBridge } from "@/lib/bridge-context";
import { prewarmBridgeWallets } from "@/lib/bridge-prewarm";
import { CCTP_CHAIN_LIST, cctpChainListForMode, type CctpChainId } from "@/lib/cctp-chains";
import type { BridgeGasQuote } from "@/lib/cctp";
import { parseUsdc } from "@/lib/chain";
import { useEvmAddressValidate } from "@/lib/use-evm-validate";
import { appLockBlocksLiveReads, useLiveWallet } from "@/lib/use-live-wallet";
import { startVisibilityGatedInterval } from "@/lib/visibility-poll";
import { networkModeHeaders, useNetworkMode } from "@/lib/network-mode-client";
import { useSpendSettings } from "@/lib/use-spend-settings";
import { useReducedMotion } from "@/lib/use-reduced-motion";
import { retryBackoffMs } from "@/lib/ui-retry";
import { cn } from "@/lib/utils";

export interface ChainOption {
  id: CctpChainId;
  name: string;
  shortName: string;
  icon: string;
  speed: "Speed" | "Slow";
  gasSymbol: string;
  balance: number;
  gasBalance: number;
}

export const SUPPORTED_CHAINS: ChainOption[] = CCTP_CHAIN_LIST.map((c) => ({
  id: c.id,
  name: c.name,
  shortName: c.shortName,
  icon: c.icon,
  speed: c.speed,
  gasSymbol: c.gasSymbol,
  balance: 0,
  gasBalance: 0,
}));

export function getAmountTypography(len: number) {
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

export function formatReceiveAmount(val: string): string {
  if (val.includes("e") || val.includes("E")) {
    const [numPart] = val.split(/[eE]/);
    const clean = numPart.replace(".", "");
    return `${clean.slice(0, 8)}...`;
  }
  const [intPart] = val.split(".");
  if (intPart && intPart.length >= 8) {
    return `${intPart.slice(0, 8)}...`;
  }
  return val;
}

export type BridgeStage = "entry" | "review" | "bridging" | "success";

export function CctpBridgeView({
  isDrawer = false,
  active = true,
  balances,
}: {
  isDrawer?: boolean;
  active?: boolean;
  onClose?: () => void;
  /** Per-chain balances to show instead of the live wallet's (the landing demo, with `active` off). */
  balances?: Record<string, { usdc: number; gas: number }>;
}) {
  const { txState, startBridge, executeManualClaim, isClaimingManual, retryBridge, resetBridge } = useBridge();
  const [networkMode] = useNetworkMode();
  const {
    remote: liveWalletRemote,
    multiChainBalances: sseMultiChainBalances,
    refreshBalances,
  } = useLiveWallet({ enabled: active, includeMultiChain: true, includeNotifications: false });
  const liveWallet = liveWalletRemote.status === "ready" ? liveWalletRemote.data.wallet : null;
  const isWalletLoading = liveWalletRemote.status === "loading";
  const [copiedError, setCopiedError] = useState(false);
  const [quoteBalances, setQuoteBalances] = useState<Record<string, { usdc: number; gas: number }>>({});
  const [gasQuote, setGasQuote] = useState<BridgeGasQuote | null>(null);
  const [gasQuoteKey, setGasQuoteKey] = useState<string | null>(null);
  const [isLoadingQuote, setIsLoadingQuote] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [quoteRetryNonce, setQuoteRetryNonce] = useState(0);

  const arcLiveBalance = liveWallet ? Number(liveWallet.balance) : Number.NaN;
  const liveBalances: Record<string, { usdc: number; gas: number }> = {
    ...quoteBalances,
    ...sseMultiChainBalances,
    ...(Number.isFinite(arcLiveBalance) ? { arc: { usdc: arcLiveBalance, gas: arcLiveBalance } } : {}),
    ...balances,
  };
  const isBalancesLoading = Boolean(isWalletLoading && !liveWallet && Object.keys(liveBalances).length === 0);

  const handleCopyError = () => {
    if (!txState?.errorMessage) return;
    navigator.clipboard.writeText(txState.errorMessage);
    setCopiedError(true);
    setTimeout(() => setCopiedError(false), 2000);
  };

  const supportedChains = useMemo<ChainOption[]>(
    () =>
      cctpChainListForMode(networkMode).map((c) => ({
        id: c.id,
        name: c.name,
        shortName: c.shortName,
        icon: c.icon,
        speed: c.speed,
        gasSymbol: c.gasSymbol,
        balance: 0,
        gasBalance: 0,
      })),
    [networkMode],
  );
  const [selectedSourceChain, setSourceChain] = useState<ChainOption | null>(null);
  const [selectedDestChain, setDestChain] = useState<ChainOption | null>(null);
  // Chain ids are stable across environments, but names/icons/domains are not. Canonicalize the
  // stored selection against the active mode during render so mainnet never renders testnet labels.
  const sourceChain = selectedSourceChain
    ? supportedChains.find((c) => c.id === selectedSourceChain.id) ?? selectedSourceChain
    : null;
  const destChain = selectedDestChain
    ? supportedChains.find((c) => c.id === selectedDestChain.id) ?? selectedDestChain
    : null;

  const isBridging = Boolean(txState && (txState.isActive || txState.isCompleted || txState.isFailed));

  // Derive active chains from txState during bridging or completion so UI never falls back to "Select chain"
  const activeSourceChain =
    sourceChain ||
    (txState
      ? supportedChains.find(
        (c) =>
          c.name.toLowerCase() === txState.sourceChain.toLowerCase() ||
          c.shortName.toLowerCase() === txState.sourceChain.toLowerCase() ||
          c.id.toLowerCase() === txState.sourceChain.toLowerCase() ||
          txState.sourceChain.toLowerCase().includes(c.id.toLowerCase()) ||
          txState.sourceChain.toLowerCase().includes(c.shortName.toLowerCase())
      )
      : null) ||
    null;

  const activeDestChain =
    destChain ||
    (txState
      ? supportedChains.find(
        (c) =>
          c.name.toLowerCase() === txState.destChain.toLowerCase() ||
          c.shortName.toLowerCase() === txState.destChain.toLowerCase() ||
          c.id.toLowerCase() === txState.destChain.toLowerCase() ||
          txState.destChain.toLowerCase().includes(c.id.toLowerCase()) ||
          txState.destChain.toLowerCase().includes(c.shortName.toLowerCase())
      )
      : null) ||
    null;

  const [amount, setAmount] = useState<string>("");
  const [isManualClaim, setIsManualClaim] = useState<boolean>(false);
  const [fastTransfer, setFastTransfer] = useState<boolean>(true);
  const [isExternalWallet, setIsExternalWallet] = useState<boolean>(false);
  const [externalAddress, setExternalAddress] = useState<string>("");
  const [showAdditionalOptions, setShowAdditionalOptions] = useState<boolean>(false);
  const [showFeeDetails, setShowFeeDetails] = useState<boolean>(false);
  // Two-step setup wizard inside the four-stage bridge flow. Transaction state owns the
  // bridging and success stages, so setup inputs can never leak into execution views.
  const [step, setStep] = useState<"entry" | "review">("entry");
  const [stageDirection, setStageDirection] = useState<1 | -1>(1);
  const stage: BridgeStage =
    txState?.isCompleted && !txState.isFailed ? "success" : isBridging ? "bridging" : step;
  const reducedMotion = useReducedMotion();
  const wrapperRef = useRef<HTMLDivElement>(null);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [lockedMinHeight, setLockedMinHeight] = useState<number | null>(null);
  const [stageContentNode, setStageContentNode] = useState<HTMLDivElement | null>(null);
  const [stageContentHeight, setStageContentHeight] = useState<number | undefined>(undefined);

  const stageContentRef = useCallback((node: HTMLDivElement | null) => {
    setStageContentNode(node);
    if (!node) return;
    const nextHeight = node.getBoundingClientRect().height;
    if (nextHeight <= 0) return;
    setStageContentHeight((current) =>
      current !== undefined && Math.abs(current - nextHeight) < 0.5 ? current : nextHeight,
    );
  }, []);

  // Keep a fixed measured height while the outgoing step finishes its exit. The next step can
  // then enter without the container collapsing to zero or overlapping another stage.
  useEffect(() => {
    if (!stageContentNode) return;
    let frame = 0;
    const measure = () => {
      const nextHeight = stageContentNode.getBoundingClientRect().height;
      if (nextHeight <= 0) return;
      setStageContentHeight((current) =>
        current !== undefined && Math.abs(current - nextHeight) < 0.5 ? current : nextHeight,
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    observer.observe(stageContentNode);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [stageContentNode]);

  useEffect(() => () => {
    if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
  }, []);

  const trimmedExternalAddress = externalAddress.trim();
  const isZeroExternalAddress = trimmedExternalAddress.toLowerCase() === zeroAddress;
  const evmStatus = useEvmAddressValidate(
    trimmedExternalAddress,
    isExternalWallet && Boolean(destChain) && !isZeroExternalAddress,
    destChain?.id,
  );
  const validExternalRecipient =
    isExternalWallet && evmStatus.status === "valid" ? evmStatus.address : null;

  // Dropdown states
  const [selectorType, setSelectorType] = useState<"source" | "dest" | null>(null);

  const displayAmount = isBridging && txState ? txState.amount : amount;
  const typography = getAmountTypography((displayAmount || "0").length);

  const handleResetToNew = () => {
    if (wrapperRef.current) {
      const currentHeight = wrapperRef.current.getBoundingClientRect().height;
      if (currentHeight > 0) setLockedMinHeight(currentHeight);
    }
    const scroller = wrapperRef.current?.closest(".overflow-y-auto");
    if (scroller instanceof HTMLElement) {
      scroller.scrollTo({ top: 0, behavior: reducedMotion ? "auto" : "smooth" });
    }

    setStageDirection(-1);
    resetBridge();
    setAmount("");
    setSourceChain(null);
    setDestChain(null);
    setStep("entry");
    setSelectorType(null);
    setQuoteBalances({});
    setGasQuote(null);
    setGasQuoteKey(null);
    setIsLoadingQuote(false);
    setQuoteError(null);
    setIsManualClaim(false);
    setFastTransfer(true);
    setIsExternalWallet(false);
    setExternalAddress("");
    setShowAdditionalOptions(false);
    setShowFeeDetails(false);

    if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
    resetTimerRef.current = setTimeout(() => {
      setLockedMinHeight(null);
      resetTimerRef.current = null;
    }, reducedMotion ? 40 : 720);
  };

  const handleBackToEntry = () => {
    setStageDirection(-1);
    setSelectorType(null);
    setStep("entry");
  };

  const numAmount = parseFloat(amount) || 0;
  const isSameChain = Boolean(sourceChain && destChain && sourceChain.id === destChain.id);
  const canFetchQuote = Boolean(sourceChain && destChain && !isSameChain && numAmount > 0);

  // Warm the Circle wallet path only while the bridge flow is open and a chain pair is picked.
  useEffect(() => {
    if (!active) return;
    prewarmBridgeWallets(sourceChain?.id, destChain?.id);
  }, [active, sourceChain, destChain]);

  // Cached quote balances are scoped to the active network mode; never carry them across a switch.
  const [quoteBalancesMode, setQuoteBalancesMode] = useState(networkMode);
  if (quoteBalancesMode !== networkMode) {
    setQuoteBalancesMode(networkMode);
    setQuoteBalances({});
  }

  // One-shot balance refresh when a bridge completes: drop stale quote balances and re-read the
  // wallet once per completed transfer (single-flighted inside useLiveWallet; no polling).
  const lastCompletedBalanceRefreshKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!txState?.isCompleted) {
      if (!txState) lastCompletedBalanceRefreshKeyRef.current = null;
      return;
    }
    const completionKey =
      txState.mintTxHash ?? txState.idempotencyKey ?? `${txState.sourceChainId}:${txState.destChainId}:${txState.startTime}`;
    if (lastCompletedBalanceRefreshKeyRef.current === completionKey) return;
    lastCompletedBalanceRefreshKeyRef.current = completionKey;
    queueMicrotask(() => setQuoteBalances({}));
    if (active) void refreshBalances({ silent: true });
  }, [txState, active, refreshBalances]);

  const { openQuickSettings } = useQuickSettings();
  const spendSettings = useSpendSettings({ enabled: active });
  const outboundCooldown = useOutboundCooldown();
  const isBlockedByCooldown = Boolean(isExternalWallet && outboundCooldown.active);
  const bridgeLimitsApply = Boolean(isExternalWallet || spendSettings.applyLimitsInternal);
  const parsedAmountUnits =
    amount && /^\d+(\.\d{1,6})?$/.test(amount) ? parseUsdc(amount) : 0n;
  const isOverDailyLimit = Boolean(
    bridgeLimitsApply &&
      spendSettings.loaded &&
      parsedAmountUnits > 0n &&
      parsedAmountUnits > spendSettings.remainingUnits,
  );
  const quoteInputKey = canFetchQuote
    ? [
        networkMode,
        sourceChain?.id ?? "",
        destChain?.id ?? "",
        amount,
        String(isManualClaim),
        String(fastTransfer),
        validExternalRecipient ?? "",
      ].join("|")
    : null;

  // Fresh fee & gas quote fetch strictly on-demand when the Bridge flow is open on the review step,
  // with distinct chains and a valid positive amount (> 0). Paused while daily spending limit is exceeded.
  useEffect(() => {
    if (!active || step !== "review" || isBridging || !canFetchQuote || !sourceChain || !destChain || isOverDailyLimit) {
      return;
    }

    const MAX_QUOTE_AUTO_RETRIES = 2;
    // Hard client bound: fee verification must always resolve to data or a retryable error.
    // This covers the server's bounded worst case without aborting slow-but-healthy RPC fallback reads.
    const QUOTE_TIMEOUT_MS = 15_000;
    let cancelled = false;
    let activeController: AbortController | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let stopRefresh: (() => void) | undefined;
    let attempts = 0;

    async function loadQuote(): Promise<{ ok: boolean; retryable: boolean; lockPaused?: boolean }> {
      if (!sourceChain || !destChain || cancelled) return { ok: false, retryable: false };
      // A relocked session (TMA relock-on-hide, idle timeout) pauses live reads - but the gate
      // covers the whole screen meanwhile, so this screen is invisible anyway. The retry ladder
      // keeps ticking at a slow cadence with zero network cost, so the quote refires by itself
      // the moment the user unlocks instead of pinning skeletons forever.
      if (appLockBlocksLiveReads()) return { ok: false, retryable: false, lockPaused: true };
      activeController?.abort();
      const controller = new AbortController();
      activeController = controller;
      const timeoutId = setTimeout(() => controller.abort(), QUOTE_TIMEOUT_MS);
      setIsLoadingQuote(true);
      try {
        const params = new URLSearchParams();
        params.set("source", sourceChain.id);
        params.set("dest", destChain.id);
        params.set("amount", amount);
        params.set("isManualClaim", String(isManualClaim));
        params.set("fastTransfer", String(fastTransfer));
        if (validExternalRecipient) {
          params.set("destWalletAddress", validExternalRecipient);
        }

        const res = await fetch(`/api/bridge/quote?${params.toString()}`, {
          cache: "no-store",
          credentials: "include",
          headers: networkModeHeaders(undefined, networkMode),
          signal: controller.signal,
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as
            | { error?: { message?: string } }
            | null;
          const message = body?.error?.message ?? `Quote failed (${res.status})`;
          if (!cancelled) setQuoteError(message);
          return { ok: false, retryable: res.status >= 500 || res.status === 429 };
        }
        const data = (await res.json()) as {
          quote: BridgeGasQuote | null;
          balances: Record<string, { usdc: number; gas: number }> | null;
          skipped?: string;
        };
        if (cancelled) return { ok: true, retryable: false };
        if (!data.quote) {
          throw new Error(
            data.skipped
              ? "Bridge isn't available on this network yet."
              : "The fee service didn't return a quote. Try again.",
          );
        }
        if (data.balances) setQuoteBalances((prev) => ({ ...prev, ...data.balances }));
        setGasQuote(data.quote);
        setGasQuoteKey(quoteInputKey);
        setQuoteError(null);
        if (data.quote.forceManualClaim) {
          setIsManualClaim(true);
          setShowAdditionalOptions(true);
        } else if (isManualClaim) {
          setShowAdditionalOptions(true);
        }
        return { ok: true, retryable: false };
      } catch (err) {
        if (!cancelled) {
          const isTimeout = err instanceof Error && err.name === "AbortError";
          setQuoteError(
            isTimeout
              ? "Fee verification timed out. Tap Retry."
              : err instanceof Error
                ? err.message
                : "Couldn't check fees",
          );
        }
        return { ok: false, retryable: true };
      } finally {
        clearTimeout(timeoutId);
        if (activeController === controller) activeController = null;
        if (!cancelled) setIsLoadingQuote(false);
      }
    }

    const scheduleLoad = async () => {
      const result = await loadQuote();
      if (cancelled) return;
      if (result.ok) {
        attempts = 0;
        if (stopRefresh === undefined) {
          stopRefresh = startVisibilityGatedInterval(() => {
            if (!appLockBlocksLiveReads()) void loadQuote();
          }, 15_000);
        }
      } else if (result.lockPaused) {
        // Lock-paused retries never consume the failure ladder: re-check at a slow cadence
        // (zero network - the bail happens before fetch) until the unlock refires the quote.
        retryTimer = setTimeout(() => void scheduleLoad(), 2_500);
      } else if (result.retryable && attempts < MAX_QUOTE_AUTO_RETRIES) {
        const delayMs = retryBackoffMs(attempts++);
        retryTimer = setTimeout(() => void scheduleLoad(), delayMs);
      } else if (stopRefresh !== undefined) {
        stopRefresh();
        stopRefresh = undefined;
      }
    };

    const debounce = setTimeout(() => void scheduleLoad(), 300);
    return () => {
      cancelled = true;
      activeController?.abort();
      clearTimeout(debounce);
      if (stopRefresh !== undefined) stopRefresh();
      if (retryTimer !== undefined) clearTimeout(retryTimer);
    };
  }, [active, step, isBridging, canFetchQuote, sourceChain, destChain, amount, isManualClaim, fastTransfer, isOverDailyLimit, quoteRetryNonce, networkMode, validExternalRecipient, quoteInputKey]);

  const enrichedChains: ChainOption[] = supportedChains.map((c) => ({
    ...c,
    balance: liveBalances[c.id]?.usdc ?? c.balance,
    gasBalance: liveBalances[c.id]?.gas ?? c.gasBalance,
  }));

  const liveSourceBalance = sourceChain ? (liveBalances[sourceChain.id]?.usdc ?? sourceChain.balance) : 0;
  const liveDestGasBalance = destChain ? (liveBalances[destChain.id]?.gas ?? destChain.gasBalance) : 0;

  // USDC Super App Fee Model:
  // - Arc destination: 100% Free ($0 gas + 0% platform fee -> 1:1 USDC)
  // - Non-Arc destination: Live buffered gas recovery + 0.05% platform fee (0 gas if Manual Claim)
  // - Fast Transfer (if supported by route): 10-20s finality with Circle's live bps fee
  const hasMatchingGasQuote = Boolean(
    gasQuote &&
      destChain &&
      gasQuote.destChain === destChain.id &&
      quoteInputKey !== null &&
      gasQuoteKey === quoteInputKey,
  );
  const fb = hasMatchingGasQuote && gasQuote ? gasQuote.feeBreakdown : undefined;
  const isArcFree = Boolean(fb?.isArcFree);
  // Every fee/bps/"You'll receive" value below comes from the live quote (fb) or is 0 while it
  // loads, never a hardcoded guess (the panel renders skeletons / "-" instead).
  const platformFeeBps = fb?.platformFeeBps ?? 0;
  const platformFeeUsdc = fb?.platformFeeUsdc ?? 0;
  const gasFeeUsdc = fb?.gasFeeUsdc ?? 0;
  const feeAmount = fb ? (isArcFree ? 0 : gasFeeUsdc + platformFeeUsdc) : 0;
  const fastTransferSupported = Boolean(sourceChain && sourceChain.id !== "arc");
  const fastTransferEnabled = Boolean(fastTransferSupported && fastTransfer);
  const fastFeeBps = fb?.fastFeeBps ?? 0;
  const fastFeeUsdc = fastTransferEnabled && fb?.fastTransferEnabled ? fb.fastFeeUsdc : 0;
  const netReceiveUsdc = fb?.netReceiveUsdc ?? 0;
  const totalCombinedFeeUsdc = fb?.totalFeeUsdc ?? 0;
  const isAmountBelowFee = Boolean(
    destChain && numAmount > 0 && totalCombinedFeeUsdc > 0 && netReceiveUsdc <= 0,
  );
  const receiveAmount = netReceiveUsdc > 0 ? netReceiveUsdc.toFixed(4) : "0.0000";
  const freeFeeLabel = isArcFree || networkMode === "testnet" ? "Free · Sponsored" : "0.00 USDC";
  const successNetworkFee = !fb
    ? freeFeeLabel
    : fb.forwarded
      ? "$" + (Number(fb.forwardMaxFeeUnits ?? 0n) / 1_000_000).toFixed(4)
      : gasFeeUsdc > 0
        ? "$" + gasFeeUsdc.toFixed(4)
        : freeFeeLabel;
  const successFazerFee = fb && platformFeeUsdc > 0 ? "$" + platformFeeUsdc.toFixed(4) : freeFeeLabel;

  const isInsufficientBalance = Boolean(sourceChain && numAmount > liveSourceBalance);
  const isQuotePending = Boolean(
    !isOverDailyLimit && canFetchQuote && destChain && (isLoadingQuote || !hasMatchingGasQuote),
  );
  const isBridgeTemporarilyUnavailable = Boolean(
    hasMatchingGasQuote && gasQuote?.bridgeDisabled,
  );
  const hasAmountError = !isBridging && numAmount > 0 && (!sourceChain || isInsufficientBalance);

  const isExternalAddressPending = Boolean(
    isExternalWallet &&
    trimmedExternalAddress.length > 0 &&
    !isZeroExternalAddress &&
    evmStatus.status === "loading",
  );
  const isExternalAddressInvalid = Boolean(
    isExternalWallet &&
    (trimmedExternalAddress.length === 0 ||
      isZeroExternalAddress ||
      evmStatus.status === "invalid"),
  );
  const isExternalAddressValid = Boolean(
    isExternalWallet && !isZeroExternalAddress && evmStatus.status === "valid",
  );

  let disabledButtonLabel = "Enter an amount";
  if (!sourceChain && !destChain) {
    disabledButtonLabel = "Select chain";
  } else if (!sourceChain) {
    disabledButtonLabel = "Select source chain";
  } else if (!destChain) {
    disabledButtonLabel = "Select destination chain";
  } else if (isSameChain) {
    disabledButtonLabel = "Select different chains";
  } else if (!amount || numAmount <= 0) {
    disabledButtonLabel = "Enter an amount";
  } else if (isInsufficientBalance) {
    disabledButtonLabel = "Insufficient balance";
  } else if (isBlockedByCooldown) {
    disabledButtonLabel = "Outbound transfers paused";
  } else if (isOverDailyLimit) {
    disabledButtonLabel = "Exceeds daily limit";
  } else if (isAmountBelowFee) {
    disabledButtonLabel = `Amount must exceed $${feeAmount.toFixed(2)} fee`;
  } else if (isExternalWallet && trimmedExternalAddress.length === 0) {
    disabledButtonLabel = "Enter recipient address";
  } else if (isExternalWallet && isZeroExternalAddress) {
    disabledButtonLabel = "Invalid address";
  } else if (isExternalAddressPending) {
    disabledButtonLabel = "Checking address...";
  } else if (isExternalAddressInvalid) {
    disabledButtonLabel = "Invalid address";
  } else if (quoteError && !isLoadingQuote) {
    disabledButtonLabel = "Couldn't check fees";
  } else if (isQuotePending) {
    disabledButtonLabel = "Verifying fees...";
  } else if (isBridgeTemporarilyUnavailable) {
    disabledButtonLabel = gasQuote?.policyMessage ?? "Bridge temporarily unavailable";
  } else if (hasMatchingGasQuote && gasQuote?.forceReason === "below_minimum") {
    disabledButtonLabel = gasQuote.policyMessage ?? "Below minimum amount";
  }

  const isTransferDisabled = Boolean(
    !sourceChain ||
    !destChain ||
    isSameChain ||
    numAmount <= 0 ||
    isInsufficientBalance ||
    isBlockedByCooldown ||
    isOverDailyLimit ||
    isAmountBelowFee ||
    (isExternalWallet && !isExternalAddressValid) ||
    isQuotePending ||
    Boolean(quoteError && !isLoadingQuote) ||
    isBridgeTemporarilyUnavailable ||
    (hasMatchingGasQuote && gasQuote?.forceReason === "below_minimum"),
  );

  // Step 1 "Preview" gating covers only entry inputs, quote/fee problems surface on Step 2.
  let previewLabel = "Select chain";
  if (!sourceChain && !destChain) previewLabel = "Select chain";
  else if (!sourceChain) previewLabel = "Select source chain";
  else if (!destChain) previewLabel = "Select destination chain";
  else if (isSameChain) previewLabel = "Select different chains";
  else if (!amount || numAmount <= 0) previewLabel = "Enter an amount";
  else if (isInsufficientBalance) previewLabel = "Insufficient balance";
  else if (isOverDailyLimit) previewLabel = "Exceeds daily limit";
  else previewLabel = "Preview";

  const isPreviewDisabled = Boolean(
    !sourceChain ||
    !destChain ||
    isSameChain ||
    numAmount <= 0 ||
    isInsufficientBalance ||
    isOverDailyLimit,
  );
  const isPreviewLimitActionable = isPreviewDisabled && previewLabel === "Exceeds daily limit";

  const handlePreview = () => {
    if (isPreviewDisabled) return;
    setStageDirection(1);
    setStep("review");
  };

  // Desktop: Enter on Step 1 acts like tapping Preview (not while a chain dropdown or a
  // focused control owns the key).
  useEffect(() => {
    if (isBridging || step !== "entry" || selectorType) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Enter") return;
      const target = e.target as HTMLElement | null;
      if (target && target.closest("input, textarea, select, button, a")) return;
      if (isPreviewDisabled) return;
      e.preventDefault();
      setStageDirection(1);
      setStep("review");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isBridging, step, selectorType, isPreviewDisabled]);

  const handleConfirmTransfer = () => {
    if (!sourceChain || !destChain) return;
    setStageDirection(1);
    if (isExternalWallet && evmStatus.status !== "valid") return;
    void startBridge({
      sourceChainId: sourceChain.id,
      destChainId: destChain.id,
      sourceChain: sourceChain.name,
      destChain: destChain.name,
      amount: amount || "0",
      receiveAmount,
      isManualClaim,
      fastTransfer: fastTransferEnabled,
      recipientAddress: isExternalWallet && evmStatus.status === "valid" ? evmStatus.address : null,
      quoteToken: hasMatchingGasQuote ? gasQuote?.quoteToken : undefined,
    });
  };

  const stageSurfaceClass = isDrawer
    ? "rounded-[28px] sm:rounded-[32px] bg-card border border-border/80 shadow-xs p-4 sm:p-5"
    : "";

  return (
    <div
      ref={wrapperRef}
      style={lockedMinHeight ? { minHeight: lockedMinHeight + "px" } : undefined}
      className={cn("w-full", !isDrawer && "max-w-lg mx-auto")}
    >
      <div
        className={cn(
          !isDrawer && "rounded-[28px] sm:rounded-[32px] bg-card border border-border/80 shadow-xs p-4 sm:p-5",
          !isDrawer && (selectorType && stage === "entry" ? "overflow-visible" : "overflow-hidden"),
        )}
      >
      {/* Fazer wizard step transition: directional slide + opacity inside a measured viewport,
          matching SendWizard while the fixed height prevents accordion snaps. */}
      <motion.div
        className={cn(
          "relative w-full",
          selectorType && stage === "entry" ? "overflow-visible" : "overflow-hidden",
        )}
        initial={false}
        animate={stageContentHeight ? { height: stageContentHeight } : undefined}
        transition={{ duration: reducedMotion ? 0 : 0.24, ease: [0.16, 1, 0.3, 1] }}
      >
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={"bridge-stage-" + stage + (reducedMotion ? "-still" : "-moving")}
            ref={stageContentRef}
            initial={reducedMotion ? false : { opacity: 0, x: 18 * stageDirection }}
            animate={{ opacity: 1, x: 0 }}
            exit={reducedMotion ? { opacity: 0 } : { opacity: 0, x: -18 * stageDirection }}
            transition={{ duration: reducedMotion ? 0 : 0.2, ease: [0.16, 1, 0.3, 1] }}
            className="w-full"
          >
            {stage === "entry" ? (
              <div
                className={cn(
                  stageSurfaceClass,
                  selectorType ? "overflow-visible" : "overflow-hidden",
                )}
              >
        <div className="relative flex items-center justify-between gap-1.5 sm:gap-2">
          {/* Source Selector Button */}
          <button
            type="button"
            disabled={isBridging}
            onClick={() => {
              if (isBridging) return;
              setSelectorType(selectorType === "source" ? null : "source");
            }}
            className={cn(
              "flex-1 min-w-0 h-11 px-3 sm:px-3.5 rounded-full border flex items-center justify-between gap-1.5 sm:gap-2 transition-all",
              isBridging ? "cursor-default opacity-85" : "cursor-pointer",
              selectorType === "source"
                ? "border-foreground/80 dark:border-white/80 bg-slate-100 dark:bg-slate-800 ring-2 ring-foreground/15 dark:ring-white/20"
                : "border-border/80 bg-slate-50 dark:bg-secondary hover:bg-slate-100 dark:hover:bg-accent"
            )}
          >
            <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
              {activeSourceChain ? (
                <>
                  <Image
                    src={activeSourceChain.icon}
                    alt={activeSourceChain.name}
                    width={20}
                    height={20}
                    className="size-5 rounded-full shrink-0"
                  />
                  <span className="text-[12.5px] sm:text-[13.5px] font-semibold text-foreground truncate">
                    {activeSourceChain.shortName}
                  </span>
                </>
              ) : (
                <>
                  <Globe className="size-4 sm:size-4.5 text-muted-foreground shrink-0" />
                  <span className="text-[12px] sm:text-[13px] font-medium text-muted-foreground truncate">
                    Select chain
                  </span>
                </>
              )}
            </div>
            <ChevronDown
              className={cn(
                "size-3 sm:size-3.5 text-muted-foreground shrink-0 transition-transform duration-150",
                selectorType === "source" && "rotate-180",
              )}
            />
          </button>

          {/* Swap Chains Button (Hover flips arrow 180° left, Click swaps source & dest) */}
          <button
            type="button"
            disabled={isBridging}
            onClick={() => {
              if (isBridging) return;
              const prevSource = sourceChain;
              setSourceChain(destChain);
              setDestChain(prevSource);
              setSelectorType(null);
            }}
            title="Swap chains"
            aria-label="Swap chains"
            className={cn(
              "p-1.5 -mx-0.5 rounded-full text-muted-foreground transition-all shrink-0",
              isBridging
                ? "cursor-default opacity-40"
                : "hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-foreground cursor-pointer group active:scale-90"
            )}
          >
            <ArrowRight className="size-4 transition-transform duration-300 ease-in-out group-hover:rotate-180" />
          </button>

          {/* Destination Selector Button */}
          <button
            type="button"
            disabled={isBridging}
            onClick={() => {
              if (isBridging) return;
              setSelectorType(selectorType === "dest" ? null : "dest");
            }}
            className={cn(
              "flex-1 min-w-0 h-11 px-3 sm:px-3.5 rounded-full border flex items-center justify-between gap-1.5 sm:gap-2 transition-all",
              isBridging ? "cursor-default opacity-85" : "cursor-pointer",
              selectorType === "dest"
                ? "border-foreground/80 dark:border-white/80 bg-slate-100 dark:bg-slate-800 ring-2 ring-foreground/15 dark:ring-white/20"
                : "border-border/80 bg-slate-50 dark:bg-secondary hover:bg-slate-100 dark:hover:bg-accent"
            )}
          >
            <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
              {activeDestChain ? (
                <>
                  <Image
                    src={activeDestChain.icon}
                    alt={activeDestChain.name}
                    width={20}
                    height={20}
                    className="size-5 rounded-full shrink-0"
                  />
                  <span className="text-[12.5px] sm:text-[13.5px] font-semibold text-foreground truncate">
                    {activeDestChain.shortName}
                  </span>
                </>
              ) : (
                <>
                  <Globe className="size-4 sm:size-4.5 text-muted-foreground shrink-0" />
                  <span className="text-[12px] sm:text-[13px] font-medium text-muted-foreground truncate">
                    Select chain
                  </span>
                </>
              )}
            </div>
            <ChevronDown
              className={cn(
                "size-3 sm:size-3.5 text-muted-foreground shrink-0 transition-transform duration-150",
                selectorType === "dest" && "rotate-180",
              )}
            />
          </button>

          {/* Chain Selection Dropdown Popup */}
          {selectorType ? (
            <>
              <div
                className="fixed inset-0 z-30"
                onClick={() => setSelectorType(null)}
              />
              <div className="absolute top-13 inset-x-0 z-40 rounded-2xl bg-card border border-border shadow-none p-2 animate-in fade-in zoom-in-95 duration-150">
                {/* Chains List */}
                <div className="max-h-60 overflow-y-auto overscroll-contain space-y-1 thin-scrollbar pr-1">
                  {enrichedChains.map((c) => {
                    const isOppositeSelection =
                      selectorType === "source"
                        ? destChain?.id === c.id
                        : sourceChain?.id === c.id;

                    return (
                      <button
                        key={c.id}
                        type="button"
                        disabled={isOppositeSelection}
                        onClick={() => {
                          if (isOppositeSelection) return;
                          if (selectorType === "source") {
                            setSourceChain(c);
                            if (destChain?.id === c.id) setDestChain(null);
                          } else {
                            setDestChain(c);
                            if (sourceChain?.id === c.id) setSourceChain(null);
                          }
                          setSelectorType(null);
                        }}
                        className={cn(
                          "w-full flex items-center justify-between p-2 rounded-xl transition-colors",
                          isOppositeSelection
                            ? "opacity-35 cursor-not-allowed bg-transparent pointer-events-none"
                            : "hover:bg-muted/70 cursor-pointer"
                        )}
                      >
                        <div className="flex items-center gap-2.5">
                          <Image
                            src={c.icon}
                            alt={c.name}
                            width={22}
                            height={22}
                            className="size-5.5 rounded-full shrink-0"
                          />
                          <span className="text-[13px] font-semibold text-foreground">
                            {c.name}
                          </span>
                        </div>
                        {isOppositeSelection ? (
                          <span className="text-[10.5px] font-medium text-muted-foreground px-2 py-0.5 rounded bg-muted">
                            {selectorType === "dest" ? "Source" : "Destination"}
                          </span>
                        ) : (
                          <span
                            className={cn(
                              "text-[11px] font-semibold px-2 py-0.5 rounded-md",
                              c.speed === "Speed"
                                ? "text-foreground font-bold"
                                : "text-muted-foreground font-normal"
                            )}
                          >
                            {c.speed}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          ) : null}
        </div>

        {/* Amount Display Area (driven by built-in NumericKeypad, zero native OS keyboard disruption) */}
        <div
          className={cn(
            "flex flex-col items-center justify-center pt-1 pb-1 select-none mt-2 transition-all duration-300",
            isBridging ? "min-h-[64px]" : "min-h-[76px]",
          )}
        >
          <div
            role="status"
            aria-label="Bridge amount"
            className={cn("relative flex items-center justify-center transition-transform duration-200 ease-out", typography.translateClass)}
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
            {/* USDC placed directly adjacent to the number, vertically centered */}
            <span
              className={cn(
                "absolute left-full top-[53%] -translate-y-1/2 font-normal text-muted-foreground/80 select-none whitespace-nowrap leading-none transition-[font-size,left] duration-200 ease-out",
                typography.gapClass,
                typography.usdcClass
              )}
            >
              USDC
            </span>
          </div>

          {/* Balance pill with click-to-max, or Warning message (Smoothly collapses when bridging) */}
          <AnimatePresence initial={false}>
            {!isBridging && (
              <motion.div
                key="bridge-balance-pill"
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
                className="overflow-hidden w-full flex justify-center"
              >
                <div className="flex items-center justify-center mt-2 min-h-[28px] overflow-hidden">
                  <AnimatePresence mode="wait">
                    {hasAmountError ? (
                      <motion.div
                        key="error"
                        initial={{ opacity: 0, y: 3 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -3 }}
                        transition={{ duration: 0.18, ease: "easeOut" }}
                        className="flex items-center gap-1.5 text-[11.5px] sm:text-[12px] font-medium text-destructive select-none whitespace-nowrap"
                      >
                        <AlertCircle className="size-3.5 shrink-0 fill-destructive text-white dark:text-slate-900" />
                        <span className="whitespace-nowrap">
                          {!sourceChain
                            ? "You have 0 USDC on selected chain"
                            : `You have ${liveSourceBalance.toLocaleString("en-US", { minimumFractionDigits: 4 })} USDC`}
                        </span>
                        {sourceChain ? (
                          <button
                            type="button"
                            onClick={() => setAmount(computePercentageAmount(liveSourceBalance, 1))}
                            className="ml-1 px-2.5 py-0.5 rounded-full bg-slate-100 dark:bg-white/10 text-destructive text-[11px] font-bold hover:bg-slate-200/80 dark:hover:bg-white/15 transition-colors cursor-pointer shrink-0 whitespace-nowrap"
                          >
                            Max
                          </button>
                        ) : null}
                      </motion.div>
                    ) : sourceChain && isBalancesLoading && !(sourceChain.id in liveBalances) ? (
                      <motion.div
                        key="balance-skeleton"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        transition={{ duration: 0.15 }}
                        className="flex items-center justify-center"
                      >
                        <Skeleton className="h-6 w-36 rounded-full" />
                      </motion.div>
                    ) : sourceChain ? (
                      <motion.div
                        key="balance"
                        initial={{ opacity: 0, y: 3 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -3 }}
                        transition={{ duration: 0.18, ease: "easeOut" }}
                        className="flex items-center gap-2 flex-wrap justify-center"
                      >
                        <div className="px-3.5 py-1 rounded-full bg-slate-100 dark:bg-secondary/60 border border-slate-200/60 dark:border-white/5 text-[12px] font-medium text-muted-foreground whitespace-nowrap">
                          Balance: {liveSourceBalance.toLocaleString("en-US", { minimumFractionDigits: 4 })} USDC
                        </div>
                        <button
                          type="button"
                          onClick={() => setAmount(computePercentageAmount(liveSourceBalance, 1))}
                          className="px-3 py-1 rounded-full bg-sky-50 dark:bg-sky-950/40 text-sky-600 dark:text-sky-400 text-[12px] font-bold hover:bg-sky-100 dark:hover:bg-sky-900/50 transition-colors cursor-pointer"
                        >
                          Max
                        </button>
                      </motion.div>
                    ) : null}
                  </AnimatePresence>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Keypad + Preview CTA collapse in place while a bridge runs so the compact card
            settles without snapping (same height-collapse style as the status card below). */}
        <AnimatePresence initial={false}>
        {!isBridging && step === "entry" ? (
        <motion.div
          key="bridge-entry-controls"
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: "auto" }}
          exit={{ opacity: 0, height: 0 }}
          transition={{ duration: 0.26, ease: [0.16, 1, 0.3, 1] }}
          className="overflow-hidden"
        >
          <NumericKeypad
            value={amount}
            onChange={setAmount}
            balance={liveSourceBalance}
            showPercentages={Boolean(sourceChain)}
            disabled={isBridging}
            keyboardActive={!isBridging && !selectorType}
            compact
            className="mt-2"
          />
              <SpendLimitAlert
                open={isOverDailyLimit}
                action="bridge"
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
              </div>
            ) : stage === "review" ? (
              <div className={cn(stageSurfaceClass, "space-y-5 overflow-hidden")}>
          {/* Step 2 review header (Back + title) */}
          <div className="relative flex items-center justify-between h-9">
            <button
              type="button"
              onClick={handleBackToEntry}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-full bg-muted/60 hover:bg-muted active:scale-95 text-foreground text-[13px] font-medium transition-all cursor-pointer group shrink-0"
              aria-label="Back"
            >
              <ArrowLeft className="size-3.5 stroke-[2.2] group-hover:-translate-x-0.5 transition-transform" />
              <span>Back</span>
            </button>
            <span className="absolute left-1/2 -translate-x-1/2 text-[15px] font-bold tracking-tight text-foreground">
              Review Bridge
            </span>
            <div className="w-[64px] shrink-0" />
          </div>
              {/* Route & amount hero summary */}
              <div className="rounded-[24px] bg-muted/60 dark:bg-card/60 border border-border/80 dark:border-border p-4 flex flex-col items-center gap-1.5">
                <span className="text-[26px] sm:text-[30px] font-extrabold tracking-tight fazer-num text-foreground leading-none">
                  {amount}{" "}
                  <span className="text-[15px] sm:text-[17px] font-semibold text-muted-foreground">USDC</span>
                </span>
                <div className="flex items-center gap-2 text-[13px] font-semibold text-foreground">
                  {sourceChain ? (
                    <span className="inline-flex items-center gap-1.5">
                      <Image src={sourceChain.icon} alt={sourceChain.name} width={18} height={18} className="size-4.5 rounded-full" />
                      {sourceChain.shortName}
                    </span>
                  ) : null}
                  <ArrowRight className="size-3.5 text-muted-foreground" />
                  {destChain ? (
                    <span className="inline-flex items-center gap-1.5">
                      <Image src={destChain.icon} alt={destChain.name} width={18} height={18} className="size-4.5 rounded-full" />
                      {destChain.shortName}
                    </span>
                  ) : null}
                </div>
              </div>

              {/* Transaction Details Card (expands smoothly once source, destination & amount > 0 are entered) */}
              <AnimatePresence initial={false}>
                {canFetchQuote ? (
                  <motion.div
                    key="tx-details-card"
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: "auto" }}
                    exit={{ opacity: 0, height: 0 }}
                    transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
                    className="overflow-hidden"
                  >
                    <div
                      className="rounded-[24px] bg-muted/60 dark:bg-card/60 border border-border/80 dark:border-border p-4 sm:p-4.5 space-y-3.5 text-[13.5px] overflow-hidden"
                    >
                      <AnimatePresence initial={false}>
                        {!isOverDailyLimit ? (
                          <motion.div
                            key="bridge-primary-fee-rows"
                            initial={{ opacity: 0, height: 0 }}
                            animate={{ opacity: 1, height: "auto" }}
                            exit={{ opacity: 0, height: 0 }}
                            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                            className="space-y-3.5 overflow-hidden"
                          >
                            {/* Row 1: Estimated Time */}
                            <div className="flex items-center justify-between">
                              <span className="text-[#64748b] dark:text-slate-400 font-medium whitespace-nowrap">Estimated Time</span>
                              <div className="flex items-center gap-1.5 font-bold text-slate-900 dark:text-white whitespace-nowrap text-[13.5px]">
                                <Clock className="size-3.5 text-[#64748b] dark:text-slate-400 stroke-[2.2]" />
                                <span>{fastTransferEnabled ? "10 - 20 Secs" : "1 - 20 Mins"}</span>
                              </div>
                            </div>

                            {/* Row 1.5: Bridge Fee Breakdown, every value comes from the live quote
                                (fb); skeletons while it loads, "-" when it failed. */}
                            {destChain ? (
                              <div className="space-y-1.5">
                                <div className="flex items-center justify-between">
                                  <span className="text-[#64748b] dark:text-slate-400 font-medium whitespace-nowrap">
                                    Fazer Fee{fb && platformFeeBps > 0 ? ` (${(platformFeeBps / 100).toFixed(2)}%)` : ""}
                                  </span>
                                  {!fb && !quoteError ? (
                                    <Skeleton className="h-4 w-16 rounded-full bg-muted" />
                                  ) : !fb ? (
                                    <span className="font-semibold text-slate-900 dark:text-white whitespace-nowrap text-[13px]">-</span>
                                  ) : platformFeeUsdc === 0 ? (
                                    <span className="inline-flex items-center rounded-full bg-success/10 text-success px-2.5 py-0.5 text-[12px] font-bold">
                                      Free ($0.00)
                                    </span>
                                  ) : (
                                    <span className="font-semibold text-slate-900 dark:text-white whitespace-nowrap text-[13px]">
                                      ${platformFeeUsdc.toFixed(4)}
                                    </span>
                                  )}
                                </div>
                                {fb?.forwarded || !fb ? (
                                  <>
                                    <div className="flex items-center justify-between">
                                      <span className="text-[#64748b] dark:text-slate-400 font-medium whitespace-nowrap">
                                        {fb?.forwarded ? "Network fee (Circle)" : "Network Gas (USDC)"}
                                      </span>
                                      {!fb && !quoteError ? (
                                        <Skeleton className="h-4 w-16 rounded-full bg-muted" />
                                      ) : !fb ? (
                                        <span className="font-semibold text-slate-900 dark:text-white whitespace-nowrap text-[13px]">-</span>
                                      ) : fb?.forwarded ? (
                                        <span className="font-semibold text-slate-900 dark:text-white whitespace-nowrap text-[13px]">
                                          ${(Number(fb.forwardMaxFeeUnits ?? 0n) / 1_000_000).toFixed(4)}
                                        </span>
                                      ) : (
                                        <span className="font-semibold text-slate-900 dark:text-white whitespace-nowrap text-[13px]">
                                          ${gasFeeUsdc.toFixed(4)}
                                        </span>
                                      )}
                                    </div>
                                    {fb?.forwarded && (fb.sourceGasFeeUsdc ?? 0) > 0 ? (
                                      <div className="flex items-center justify-between">
                                        <span className="text-[#64748b] dark:text-slate-400 font-medium whitespace-nowrap">
                                          {sourceChain?.shortName ?? "Source"} Gas (USDC)
                                        </span>
                                        <span className="font-semibold text-slate-900 dark:text-white whitespace-nowrap text-[13px]">
                                          ${(fb.sourceGasFeeUsdc ?? 0).toFixed(4)}
                                        </span>
                                      </div>
                                    ) : null}
                                  </>
                                ) : BigInt(fb.gasFeeUnits) > 0n ? (
                                  <div className="flex items-center justify-between">
                                    <span className="text-[#64748b] dark:text-slate-400 font-medium whitespace-nowrap">
                                      {sourceChain?.id === "solana"
                                        ? "Solana Burn & Rent (USDC)"
                                        : `${sourceChain?.shortName ?? "Network"} Gas (USDC)`}
                                    </span>
                                    <span className="font-semibold text-slate-900 dark:text-white whitespace-nowrap text-[13px]">
                                      ${gasFeeUsdc.toFixed(4)}
                                    </span>
                                  </div>
                                ) : (
                                  <div className="flex items-center justify-between">
                                    <span className="text-[#64748b] dark:text-slate-400 font-medium whitespace-nowrap">
                                      Network Gas
                                    </span>
                                    <span className="inline-flex items-center rounded-full bg-success/10 text-success px-2.5 py-0.5 text-[12px] font-bold">
                                      Sponsored ($0.00)
                                    </span>
                                  </div>
                                )}
                                {sourceChain?.id === "arc" && gasQuote?.arcQuota && !gasQuote.arcQuota.isFreeAvailable ? (
                                  <div className="text-[11.5px] text-muted-foreground pt-0.5">
                                    Daily free Arc limit reached (50/50 · resets 00:00 UTC), exact Arc gas covered in USDC, 0% Fazer fee.
                                  </div>
                                ) : null}
                                {fb?.fastTransferEnabled && fastFeeUsdc > 0 ? (
                                  <div className="flex items-center justify-between">
                                    <span className="text-[#64748b] dark:text-slate-400 font-medium whitespace-nowrap">
                                      Fast Transfer Fee ({(fastFeeBps / 100).toFixed(3).replace(/0+$/, "").replace(/\.$/, "")}%)
                                    </span>
                                    <span className="font-semibold text-slate-900 dark:text-white whitespace-nowrap text-[13px]">
                                      ${fastFeeUsdc.toFixed(4)}
                                    </span>
                                  </div>
                                ) : null}
                              </div>
                            ) : null}
                          </motion.div>
                        ) : null}
                      </AnimatePresence>

                      {/* Row 2: You'll receive */}
                      <div
                        className={cn(
                          "flex items-center justify-between gap-2",
                          !isOverDailyLimit && "pt-3 border-t border-slate-200/80 dark:border-white/10",
                        )}
                      >
                        <span className="font-bold text-slate-900 dark:text-white text-[14px] sm:text-[15px] whitespace-nowrap">
                          You&apos;ll receive
                        </span>
                        {isQuotePending ? (
                          <Skeleton className="h-5 w-24 rounded-full bg-muted" />
                        ) : !fb && quoteError ? (
                          <span className="text-[14.5px] sm:text-[16px] font-extrabold text-slate-900 dark:text-white shrink-0 whitespace-nowrap tracking-tight">
                            -
                          </span>
                        ) : (
                          <span className="text-[14.5px] sm:text-[16px] font-extrabold text-slate-900 dark:text-white shrink-0 whitespace-nowrap tracking-tight">
                            {formatReceiveAmount(receiveAmount)} USDC
                          </span>
                        )}
                      </div>

                      {/* Row 2.5: Fast Transfer Toggle (Collapses into Additional Options when over daily limit) */}
                      <AnimatePresence initial={false}>
                        {!isOverDailyLimit ? (
                          <motion.div
                            key="bridge-fast-transfer-row"
                            initial={{ opacity: 0, height: 0 }}
                            animate={{ opacity: 1, height: "auto" }}
                            exit={{ opacity: 0, height: 0 }}
                            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                            className="overflow-hidden"
                          >
                            <div className="pt-2.5 border-t border-slate-200/80 dark:border-white/10 flex items-center justify-between gap-3">
                              <div className="min-w-0">
                                <div className="font-semibold text-slate-900 dark:text-white text-[13.5px]">
                                  Fast Transfer
                                </div>
                                <p className="text-[11.5px] text-[#64748b] dark:text-slate-400">
                                  {!fastTransferSupported
                                    ? "Fast transfer unsupported"
                                    : fastTransferEnabled && !fb && !quoteError
                                      ? (
                                          <>
                                            10-20s finality · <Skeleton className="inline-block h-3 w-8 rounded-full bg-muted align-middle" /> Circle fee
                                          </>
                                        )
                                      : fastTransferEnabled && !fb
                                        ? "10-20s finality · -% Circle fee"
                                        : fastTransferEnabled
                                          ? `10-20s finality · ${(fastFeeBps / 100).toFixed(3).replace(/0+$/, "").replace(/\.$/, "")}% Circle fee`
                                          : "Standard finality (1-20 mins · 0% Circle fee)"}
                                </p>
                              </div>
                              <Switch
                                checked={fastTransferSupported && fastTransfer}
                                disabled={!fastTransferSupported}
                                onCheckedChange={setFastTransfer}
                                aria-label="Toggle Fast Transfer"
                              />
                            </div>
                          </motion.div>
                        ) : null}
                      </AnimatePresence>

                      {/* Row 3: Additional Options Dropdown */}
                      <div className="pt-2.5 border-t border-slate-200/80 dark:border-white/10">
                        <button
                          type="button"
                          onClick={() => setShowAdditionalOptions((prev) => !prev)}
                          className="w-full flex items-center justify-between text-[13.5px] text-[#64748b] dark:text-slate-400 hover:text-foreground font-medium transition-colors cursor-pointer select-none"
                          aria-expanded={showAdditionalOptions}
                        >
                          <span className="inline-flex items-center gap-2">
                            <span>Additional Options</span>
                            {gasQuote?.forceManualClaim ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-slate-200/80 dark:bg-white/10 text-slate-700 dark:text-slate-200 px-2 py-0.5 text-[11px] font-semibold">
                                <Lock className="size-2.5" /> Required
                              </span>
                            ) : isManualClaim || isExternalWallet ? (
                              <span className="inline-flex items-center rounded-full bg-slate-200/80 dark:bg-white/10 text-slate-700 dark:text-slate-200 px-2 py-0.5 text-[11px] font-semibold">
                                {(isManualClaim ? 1 : 0) + (isExternalWallet ? 1 : 0)} active
                              </span>
                            ) : null}
                          </span>
                          {showAdditionalOptions ? (
                            <ChevronUp className="size-4 text-[#64748b] dark:text-slate-400 stroke-[2.2]" />
                          ) : (
                            <ChevronDown className="size-4 text-[#64748b] dark:text-slate-400 stroke-[2.2]" />
                          )}
                        </button>

                        <AnimatePresence initial={false}>
                          {showAdditionalOptions ? (
                            <motion.div
                              key="additional-options"
                              initial={{ height: 0, opacity: 0 }}
                              animate={{ height: "auto", opacity: 1 }}
                              exit={{ height: 0, opacity: 0 }}
                              transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
                              className="overflow-hidden"
                            >
                              <div className="pt-3.5 space-y-3.5">
                                {/* Destination Mint Fee */}
                                <div className="flex items-center justify-between">
                                  <div className="flex items-center gap-1.5 whitespace-nowrap">
                                    <span className="text-[#64748b] dark:text-slate-400 font-medium">Destination Mint Fee</span>
                                    {isLoadingQuote ? (
                                      <RotateCw className="size-2.5 animate-spin text-[#64748b] dark:text-slate-400" />
                                    ) : null}
                                  </div>
                                  <span className="font-bold text-slate-900 dark:text-white whitespace-nowrap text-[13.5px]">
                                    {isManualClaim
                                      ? gasQuote && destChain
                                        ? `~${gasQuote.estimatedGasNative} ${destChain.gasSymbol} ($${gasQuote.estimatedFeeUsd.toFixed(2)})`
                                        : destChain
                                          ? `~0.0001 ${destChain.gasSymbol}`
                                          : "Self-Paid Gas"
                                      : "Sponsored By Fazer"}
                                  </span>
                                </div>

                                {/* See Fee Details Dropdown Toggle */}
                                <div>
                                  <button
                                    type="button"
                                    onClick={() => setShowFeeDetails(!showFeeDetails)}
                                    className="w-full flex items-center justify-between text-[13.5px] text-[#64748b] dark:text-slate-400 hover:text-foreground font-medium transition-colors cursor-pointer select-none"
                                  >
                                    <span>See Fee Details</span>
                                    {showFeeDetails ? (
                                      <ChevronUp className="size-4 text-[#64748b] dark:text-slate-400 stroke-[2.2]" />
                                    ) : (
                                      <ChevronDown className="size-4 text-[#64748b] dark:text-slate-400 stroke-[2.2]" />
                                    )}
                                  </button>

                                  <AnimatePresence initial={false}>
                                    {showFeeDetails ? (
                                      <motion.div
                                        key="fee-details"
                                        initial={{ height: 0, opacity: 0 }}
                                        animate={{ height: "auto", opacity: 1 }}
                                        exit={{ height: 0, opacity: 0 }}
                                        transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
                                        className="overflow-hidden"
                                      >
                                        <div className="mt-2.5 p-3.5 rounded-2xl bg-white dark:bg-secondary/70 border border-slate-200/70 dark:border-white/5 space-y-2.5 text-[13px]">
                                          <div className="flex items-center justify-between">
                                            <span className="text-[#64748b] dark:text-slate-400 font-medium whitespace-nowrap">Fazer Bridge Fee</span>
                                            <span className="font-bold text-success whitespace-nowrap">
                                              Free (0.0000 USDC)
                                            </span>
                                          </div>
                                          <div className="flex items-center justify-between">
                                            <span className="text-[#64748b] dark:text-slate-400 font-medium whitespace-nowrap">CCTP V2 Standard Fee</span>
                                            <span className="font-bold text-slate-900 dark:text-white whitespace-nowrap">0.0000 USDC</span>
                                          </div>
                                          {destChain ? (
                                            <div className="flex items-center justify-between">
                                              <span className="text-[#64748b] dark:text-slate-400 font-medium whitespace-nowrap">
                                                Your Gas Balance ({destChain.shortName})
                                              </span>
                                              <span className="font-bold text-slate-900 dark:text-white whitespace-nowrap">
                                                {liveDestGasBalance.toFixed(4)} {destChain.gasSymbol}
                                              </span>
                                            </div>
                                          ) : null}
                                        </div>
                                      </motion.div>
                                    ) : null}
                                  </AnimatePresence>
                                </div>

                                {/* Manual Claim (Self-Mint) Toggle, hidden when Circle forwarding handles the mint */}
                                {gasQuote?.forwarded ? null : (
                                <div className="pt-2 border-t border-slate-200/80 dark:border-white/10 flex items-center justify-between gap-2">
                                  <div className="flex flex-col min-w-0">
                                    <span className="font-bold text-slate-900 dark:text-white text-[14px] whitespace-nowrap inline-flex items-center gap-1.5">
                                      Manual Claim (Self-Mint)
                                      {gasQuote?.forceManualClaim ? (
                                        <Lock className="size-3.5 text-slate-500 dark:text-slate-400 shrink-0" aria-label="Locked due to gas threshold" />
                                      ) : null}
                                    </span>
                                    {gasQuote?.forceManualClaim ? (
                                      <span className="text-[12px] text-[#64748b] dark:text-slate-400 whitespace-nowrap">
                                        {gasQuote.policyMessage
                                          ? gasQuote.policyMessage
                                          : gasQuote.forceReason === "high_gas_fee"
                                            ? `Required: gas fee ($${gasQuote.estimatedFeeUsd.toFixed(2)}) > $0.10`
                                            : "Required: backend relayer gas low on destination"}
                                      </span>
                                    ) : null}
                                  </div>
                                  <button
                                    type="button"
                                    disabled={Boolean(gasQuote?.forceManualClaim) || isOverDailyLimit}
                                    onClick={() => {
                                      if (!gasQuote?.forceManualClaim && !isOverDailyLimit) setIsManualClaim(!isManualClaim);
                                    }}
                                    className={cn(
                                      "relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none",
                                      gasQuote?.forceManualClaim || isOverDailyLimit ? "cursor-not-allowed opacity-55" : "cursor-pointer",
                                      isManualClaim ? "bg-success" : "bg-slate-300 dark:bg-slate-700"
                                    )}
                                    role="switch"
                                    aria-checked={isManualClaim}
                                  >
                                    <span
                                      className={cn(
                                        "pointer-events-none inline-block size-5 transform rounded-full bg-white shadow-md ring-0 transition duration-200 ease-in-out",
                                        isManualClaim ? "translate-x-5" : "translate-x-0"
                                      )}
                                    />
                                  </button>
                                </div>
                                )}

                                {/* Receive To External Wallet Toggle + Address Input */}
                                <div className="pt-2 border-t border-slate-200/80 dark:border-white/10 space-y-2.5">
                                  <div className="flex items-center justify-between gap-2">
                                    <div className="flex flex-col min-w-0">
                                      <span className="font-bold text-slate-900 dark:text-white text-[14px] whitespace-nowrap">
                                        Receive To External Wallet
                                      </span>
                                    </div>
                                    <button
                                      type="button"
                                      disabled={isOverDailyLimit && (!isExternalWallet || spendSettings.applyLimitsInternal)}
                                      onClick={() => setIsExternalWallet((prev) => !prev)}
                                      className={cn(
                                        "relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none",
                                        isOverDailyLimit && (!isExternalWallet || spendSettings.applyLimitsInternal)
                                          ? "cursor-not-allowed opacity-55"
                                          : "cursor-pointer",
                                        isExternalWallet ? "bg-success" : "bg-slate-300 dark:bg-slate-700"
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

                                  <AnimatePresence initial={false}>
                                    {isExternalWallet ? (
                                      <motion.div
                                        key="external-wallet-input"
                                        initial={{ height: 0, opacity: 0 }}
                                        animate={{ height: "auto", opacity: 1 }}
                                        exit={{ height: 0, opacity: 0 }}
                                        transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                                        className="overflow-hidden"
                                      >
                                        <div className="space-y-1.5 pt-0.5">
                                          <div className="relative flex items-center">
                                            <input
                                              type="text"
                                              value={externalAddress}
                                              disabled={!destChain}
                                              onChange={(e) => setExternalAddress(e.target.value)}
                                              placeholder={
                                                !destChain
                                                  ? "Select destination chain first"
                                                  : destChain.id === "solana"
                                                    ? "Enter Solana wallet address"
                                                    : "Enter wallet address"
                                              }
                                              spellCheck={false}
                                              autoComplete="off"
                                              aria-label="External recipient wallet address"
                                              className={cn(
                                                "w-full h-10 rounded-xl bg-white dark:bg-secondary border pl-3.5 pr-16 text-[13px] font-sans text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none transition-colors",
                                                !destChain && "opacity-60 cursor-not-allowed bg-slate-50 dark:bg-secondary/40",
                                                isExternalAddressValid
                                                  ? "border-success/60 focus:border-success"
                                                  : isZeroExternalAddress || evmStatus.status === "invalid"
                                                    ? "border-slate-300 dark:border-white/15 focus:border-slate-400"
                                                    : "border-slate-200/90 dark:border-white/10 focus:border-slate-400 dark:focus:border-white/25"
                                              )}
                                            />
                                            <div className="absolute right-2.5 flex items-center gap-1.5">
                                              {isExternalAddressPending ? (
                                                <RotateCw className="size-3.5 animate-spin text-slate-400" aria-hidden="true" />
                                              ) : isExternalAddressValid ? (
                                                <Check className="size-3.5 text-success stroke-[2.5]" aria-hidden="true" />
                                              ) : null}
                                              {externalAddress.length > 0 ? (
                                                <button
                                                  type="button"
                                                  onClick={() => setExternalAddress("")}
                                                  aria-label="Clear address"
                                                  className="p-0.5 rounded-full text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                                                >
                                                  <X className="size-3.5" />
                                                </button>
                                              ) : null}
                                            </div>
                                          </div>

                                          {isZeroExternalAddress ? (
                                            <p className="text-[11.5px] font-medium text-destructive px-1">
                                              Zero address is not supported.
                                            </p>
                                          ) : evmStatus.status === "invalid" ? (
                                            <p className="text-[11.5px] font-medium text-destructive px-1">
                                              {evmStatus.error}
                                            </p>
                                          ) : null}
                                        </div>
                                      </motion.div>
                                    ) : null}
                                  </AnimatePresence>
                                </div>
                              </div>
                            </motion.div>
                          ) : null}
                        </AnimatePresence>
                      </div>
                    </div>
                  </motion.div>
                ) : null}
              </AnimatePresence>

              {/* Manual claim tip if active and NOT forced */}
              <AnimatePresence initial={false}>
                {isManualClaim && !gasQuote?.forceManualClaim ? (
                  <motion.div
                    key="manual-claim-tip"
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: "auto", opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
                    className="overflow-hidden -mt-3.5"
                  >
                    <div className="text-center py-0.5">
                      <button
                        type="button"
                        onClick={() => setIsManualClaim(false)}
                        className="inline-flex items-center gap-1.5 text-[12.5px] text-slate-700 dark:text-slate-300 hover:text-foreground font-medium transition-colors cursor-pointer select-none group"
                      >
                        <span>Turn off manual claim</span>
                        <span className="text-slate-400 dark:text-slate-600">·</span>
                        <span className="inline-flex items-center gap-1 text-[#0284c7] dark:text-[#38bdf8] font-medium group-hover:underline">
                          <span>for auto-sponsored mint</span>
                          <ArrowRight className="size-3.5 stroke-[2.2]" />
                        </span>
                      </button>
                    </div>
                  </motion.div>
                ) : null}
              </AnimatePresence>

              {isBridgeTemporarilyUnavailable && gasQuote?.policyMessage ? (
                <p className="text-center text-[12px] font-medium text-destructive px-2 -mt-2">
                  {gasQuote.policyMessage}
                </p>
              ) : null}

              {isExternalWallet ? <OutboundCooldownBanner /> : null}

              {/* Daily spending limit alert when external transfer (or internal-limits toggle) exceeds remaining limit */}
              <SpendLimitAlert
                open={isOverDailyLimit}
                action="bridge"
                dailyLimit={spendSettings.dailyLimitStr}
                remaining={spendSettings.remainingStr}
                amount={amount}
                onCancel={() => setAmount("")}
              />

              {/* Action Button: Fazer Standard Start Bridge Pill Button */}
              <div className={cn("flex justify-center", isManualClaim ? "-mt-2" : "pt-2")}>
                {(() => {
                  const isLimitActionable =
                    isTransferDisabled && disabledButtonLabel === "Exceeds daily limit";
                  return (
                    <button
                      type="button"
                      disabled={isTransferDisabled && !isLimitActionable}
                      onClick={
                        isLimitActionable
                          ? () => openQuickSettings("spending")
                          : handleConfirmTransfer
                      }
                      className={cn(
                        "h-11 px-9 min-w-[170px] rounded-full text-[14px] font-semibold tracking-tight transition-all select-none flex items-center justify-center",
                        isLimitActionable
                          ? "w-full sm:w-auto bg-slate-100 dark:bg-slate-800/60 text-slate-400 dark:text-slate-500 hover:bg-slate-200/80 dark:hover:bg-slate-800 hover:text-slate-600 dark:hover:text-slate-300 border border-slate-200/60 dark:border-white/5 cursor-pointer active:scale-95"
                          : isTransferDisabled
                            ? "w-full sm:w-auto bg-slate-100 dark:bg-slate-800/60 text-slate-400 dark:text-slate-500 cursor-not-allowed border border-slate-200/60 dark:border-white/5"
                            : "w-full sm:w-auto bg-theme-btn text-white shadow-none hover:brightness-110 active:scale-95 cursor-pointer",
                      )}
                    >
                      {isTransferDisabled ? disabledButtonLabel : "Start Bridge"}
                    </button>
                  );
                })()}
                {quoteError && !isLoadingQuote ? (
                  <button
                    type="button"
                    onClick={() => {
                      setQuoteError(null);
                      setQuoteRetryNonce((n) => n + 1);
                    }}
                    className="ml-3 h-11 px-5 rounded-full text-[13px] font-semibold tracking-tight text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 border border-slate-200/60 dark:border-white/10 bg-slate-100 dark:bg-slate-800/60 hover:bg-slate-200/80 dark:hover:bg-slate-800 active:scale-95 transition-all select-none"
                  >
                    Retry
                  </button>
                ) : null}
              </div>
              {quoteError && !isLoadingQuote ? (
                <div className="mt-2 flex items-center justify-center text-[11.5px] font-medium text-destructive text-center select-none">
                  <span>{quoteError}</span>
                </div>
              ) : null}
              </div>
            ) : stage === "bridging" && txState ? (
            <div className={cn(stageSurfaceClass, "space-y-5 overflow-hidden")}>
              {/* Status Card Header */}
              <div className="flex items-center justify-between gap-3 whitespace-nowrap pb-2.5 border-b border-border/50">
                <div className="flex items-center gap-1.5 text-[13.5px] sm:text-[15px] min-w-0">
                  <span className="font-bold text-foreground shrink-0">Bridge Status :</span>
                  {txState.isFailed ? (
                    <span className="font-bold text-destructive truncate">Failed</span>
                  ) : txState.isCompleted ? (
                    <span className="font-bold text-success inline-flex items-center gap-1 truncate">
                      <Check className="size-3.5 stroke-[2.5] shrink-0" /> Completed
                    </span>
                  ) : (
                    <span className="font-bold text-[#0284c7] dark:text-[#38bdf8] inline-flex items-center gap-1 min-w-0">
                      <RotateCw className="size-3 animate-spin stroke-[2.2] shrink-0" />
                      <span className="truncate">
                        {txState.claimPayload ? "Ready to Claim" : "In Progress..."}
                      </span>
                    </span>
                  )}
                </div>
                {!txState.isCompleted && (
                  <button
                    type="button"
                    onClick={handleResetToNew}
                    className="inline-flex items-center gap-1 text-[11px] sm:text-[11.5px] font-semibold text-foreground hover:text-foreground/70 transition-colors cursor-pointer border border-border/80 rounded-full px-2.5 py-1 bg-muted/40 shrink-0"
                  >
                    <Plus className="size-3 stroke-[3]" /> New Transfer
                  </button>
                )}
              </div>

              {/* Dynamic Bridge Steps List */}
              <div className="space-y-3.5 pt-1">
                {(() => {
                  const step1Label =
                    txState.sourceChainId === "solana" ? "1. Prepare Transaction" : "1. USDC Approval";
                  return txState.isManualClaim
                    ? [
                      { step: 1, label: step1Label },
                      { step: 2, label: "2. Burn Transaction" },
                      { step: 3, label: "3. Iris Attestation", sub: "(Wait 1 - 20 mins)" },
                      {
                        step: 4,
                        label: "4. Switch wallet network",
                        sub: `(To ${txState.destChain.replace(/Testnet|Sepolia|Fuji|Devnet|Amoy/gi, "").trim()})`,
                      },
                      { step: 5, label: "5. Mint Transaction", sub: "(Self-Mint)" },
                    ]
                    : [
                      { step: 1, label: step1Label },
                      { step: 2, label: "2. Burn Transaction" },
                      { step: 3, label: "3. Iris Attestation", sub: "(Wait 1 - 20 mins)" },
                      { step: 4, label: "4. Mint Transaction", sub: "(Auto-Minted)" },
                    ];
                })().map((s) => {
                  const isDone = txState.isCompleted || (!txState.isFailed && txState.currentStep > s.step);
                  const isCurrent = !txState.isCompleted && txState.currentStep === s.step;
                  const isApprovalStep = s.step === 1;
                  const isBurnStep = s.step === 2;
                  const isMintStep = txState.isManualClaim ? s.step === 5 : s.step === 4;
                  const stepExplorerUrl = isApprovalStep
                    ? txState.approvalExplorerUrl
                    : isBurnStep
                      ? txState.burnExplorerUrl
                      : isMintStep
                        ? txState.mintExplorerUrl
                        : undefined;
                  const stepLinkLabel = isApprovalStep
                    ? "Approve Tx"
                    : isBurnStep
                      ? "Burn Tx"
                      : isMintStep
                        ? "Mint Tx"
                        : null;

                  return (
                    <div key={s.step} className="flex items-center gap-2.5 text-[13px] sm:text-[13.5px] whitespace-nowrap min-w-0">
                      {/* Indicator circle */}
                      <div className="size-4.5 rounded-full flex items-center justify-center shrink-0">
                        {isDone ? (
                          <Check className="size-3.5 text-success stroke-[2.5]" />
                        ) : isCurrent ? (
                          txState.isFailed ? (
                            <div className="size-4 rounded-full text-destructive flex items-center justify-center">
                              <X className="size-3 stroke-[3]" />
                            </div>
                          ) : (
                            <RotateCw className="size-3.5 animate-spin text-slate-900 dark:text-white stroke-[2.5]" />
                          )
                        ) : (
                          <div className="size-3.5 rounded-full border border-slate-300 dark:border-slate-700" />
                        )}
                      </div>

                      {/* Step Label */}
                      <div className="flex items-center justify-between gap-1.5 min-w-0 flex-1 overflow-hidden">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className={cn(
                              "truncate",
                              isDone
                                ? "text-foreground font-medium"
                                : isCurrent
                                  ? txState.isFailed
                                    ? "font-bold text-destructive"
                                    : "font-bold text-foreground"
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
                                isMintStep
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
                          <span
                            className={cn(
                              "text-[11px] shrink-0 whitespace-nowrap font-normal",
                              isCurrent && txState.isFailed ? "text-destructive" : "text-muted-foreground"
                            )}
                          >
                            {s.sub}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Reconnecting note: a dropped stream is recovering through the idempotency-key
                  status poll. Calm and non-destructive - never a failure, never a Retry button. */}
              {txState.isReconnecting && !txState.isFailed && !txState.isCompleted ? (
                <div className="mt-4 pt-3.5 border-t fazer-hairline flex items-center gap-2 text-muted-foreground animate-in fade-in duration-200">
                  <RotateCw className="size-3.5 animate-spin shrink-0" />
                  <span className="text-[12px] font-medium leading-snug">
                    Reconnecting to check transfer status...
                  </span>
                </div>
              ) : null}

              {/* Bottom Action Area (Only shown for Failed Retry or Manual Claim) */}
              {(txState.isFailed || txState.claimPayload) && (
                <div className="mt-4 pt-3.5 border-t fazer-hairline">
                  {txState.isFailed ? (
                    <div className="space-y-3.5 animate-in fade-in duration-200">
                      <div className="flex items-start justify-between gap-2 text-destructive">
                        <div className="flex items-start gap-1.5 min-w-0 flex-1">
                          <AlertCircle className="size-3.5 shrink-0 mt-0.5" />
                          <span className="text-[12px] font-medium leading-snug break-words whitespace-pre-wrap">
                            {txState.errorMessage}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={handleCopyError}
                          className="size-6 rounded-full inline-flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-slate-100 dark:hover:bg-white/10 transition-colors cursor-pointer shrink-0 select-none"
                          title={copiedError ? "Copied" : "Copy error"}
                          aria-label={copiedError ? "Copied" : "Copy error"}
                        >
                          {copiedError ? (
                            <Check className="size-3.5 stroke-[2.5] text-success" />
                          ) : (
                            <Copy className="size-3.5 stroke-[2]" />
                          )}
                        </button>
                      </div>

                      <div className="flex justify-center">
                        <button
                          type="button"
                          onClick={retryBridge}
                          className="h-10 px-9 min-w-[150px] rounded-full bg-theme-btn text-white text-[13.5px] font-semibold hover:brightness-110 active:scale-95 transition-all cursor-pointer"
                        >
                          Retry
                        </button>
                      </div>
                    </div>
                  ) : txState.claimPayload ? (
                    <button
                      type="button"
                      disabled={isClaimingManual}
                      onClick={() => void executeManualClaim()}
                      className="w-full h-10 rounded-full bg-theme-btn text-white text-[13.5px] font-semibold hover:brightness-110 active:scale-95 transition-all cursor-pointer flex items-center justify-center gap-2 disabled:opacity-60"
                    >
                      {isClaimingManual ? <RotateCw className="size-3.5 animate-spin" /> : null}
                      {isClaimingManual ? "Minting USDC..." : `Claim ${txState.amount} USDC on ${txState.destChain}`}
                    </button>
                  ) : null}
                </div>
              )}
            </div>
            ) : stage === "success" && txState ? (
              <div className="rounded-[28px] bg-card border border-border/80 shadow-sm p-5 sm:p-6">
                <FazerReceiptCard
                  showHeader={false}
                  title="Successfully Bridged"
                  subtitle={`${txState.receiveAmount} USDC bridged from ${txState.sourceChain} to ${txState.destChain}`}
                  status={txState.mintTxHash || txState.mintExplorerUrl || txState.isCompleted ? "confirmed" : "pending"}
                  network={{ name: txState.destChain, icon: activeDestChain?.icon }}
                  networkFee={successNetworkFee}
                  fazerFee={successFazerFee}
                  txHash={{ hash: txState.mintTxHash ?? null, explorerUrl: txState.mintExplorerUrl ?? null, pendingLabel: `Confirming on ${txState.destChain}...` }}
                  expandedRows={[
                    { label: "Route", value: `${txState.sourceChain} to ${txState.destChain}` },
                    { label: "Recipient Received", value: `${txState.receiveAmount} USDC` },
                    { label: "Timestamp", value: new Date(txState.startTime).toLocaleString() },
                    ...(txState.idempotencyKey ? [{ label: "Reference ID", value: txState.idempotencyKey, copyValue: txState.idempotencyKey, mono: true }] : []),
                  ]}
                  onDone={handleResetToNew}
                />
              </div>
            ) : null}
          </motion.div>
        </AnimatePresence>
      </motion.div>
      </div>
    </div>
  );

}

