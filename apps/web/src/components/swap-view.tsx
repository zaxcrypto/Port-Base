"use client";

import { BlurredHomeSkeleton } from "@/components/mfa-lock-gate";
import { BaseSubmission, pendingBase, rememberBase, useBaseSubmission } from "@/components/base-submission";
import { isConfirming } from "@/lib/submission";
import { AnimatePresence, motion } from "motion/react";
import Image from "next/image";
import { useSyncExternalStore, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, ChevronDown, ChevronUp, RotateCw, Search, X } from "lucide-react";
import { FazerReceiptActions, FazerReceiptCard } from "@/components/fazer-receipt";
import { WizardFooter } from "@/components/wizard-footer";
import { NumericKeypad } from "@/components/numeric-keypad";
import { ReceiveDrawer } from "@/components/receive-drawer";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/dynamic-island-toast";
import { fetchWithMfaStepUp } from "@/lib/mfa-step-up-bus";
import { ApiError } from "@/lib/api/client";
import { type Approval, useApproval } from "@/lib/use-approval";
import { FloatingApprovalSheet } from "@/components/floating-approval-sheet";
import { DrawerPortal } from "@/components/drawer-shell";
import { FazerMark } from "@/components/wordmark";
import { defaultSwapSlippageBps, MIN_SWAP_AMOUNT_USD, NAV_DEVIATION_HIGH_PCT, NAV_DEVIATION_WARN_PCT, SWAP_HARD_BLOCK_LOSS_PCT, baseSwapAssets, type SwapAsset, type SwapQuote } from "@/lib/swap";
import { ETH_SEND_GAS_BUFFER } from "@/lib/send-asset-options";
import { BASE_BADGE_ICON_DATA_URI, getInlineTokenIcon } from "@/lib/token-icons";
import { formatStockAmount, TOKENIZED_STOCKS_CHANGED_EVENT } from "@/lib/tokenized-stocks";
import { bareTickerOf } from "@/lib/tokenized-stock-catalog";
import { useTokenizedStockCatalog } from "@/lib/use-tokenized-stock-catalog";
import { useAssetVisibility } from "@/lib/asset-visibility";
import { filterAndSortSwapAssets } from "@/lib/swap-picker";
import { useLiveWallet } from "@/lib/use-live-wallet";
import { useTokenizedStocks } from "@/lib/use-tokenized-stocks";
import { useNetworkMode } from "@/lib/network-mode-client";
import { useInPlainView } from "@/lib/use-in-plain-view";
import { useLazyMount } from "@/lib/use-lazy-mount";
import { useOnAnotherSite } from "@/lib/on-another-site";
import { notifyAssetActivityChanged } from "@/lib/asset-activity-refresh";
import { dispatchNotificationsChanged } from "@/lib/use-notifications";
import { clearFlowState, readFlowState, useTxReceiptPoller, writeFlowState, type InFlightTxState } from "@/lib/flow-persistence";
import { getActiveUserId, onActiveUserChange } from "@/lib/active-user";
import { scopedUserKey } from "@/lib/user-scoped-key";
import { cn } from "@/lib/utils";

function beginSwap(summary: string): InFlightTxState & { idempotencyKey: string } {
  return { idempotencyKey: crypto.randomUUID(), status: "pending", actionType: "swap", summary, startedAt: Date.now() };
}

/** Per-user swap draft key: one account's in-flight swap can never hydrate another account. */
function swapFlowKey(networkMode: string): string {
  const uid = getActiveUserId();
  return uid ? scopedUserKey(uid, `flow-swap:${networkMode}`) : scopedUserKey("guest", `flow-swap:${networkMode}`);
}

/** Silent quote refreshes allowed before an unresponsive user's loop auto-pauses (~150s at 15s each). */
const SWAP_IDLE_REFRESH_LIMIT = 10;

export type SwapStep = "entry" | "review" | "swapping" | "success";
type Step = SwapStep;
type SelectorSide = "sell" | "buy" | null;

function money(value: number): string {
  return value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function amountText(value: string): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return value;
  return n.toLocaleString("en-US", { maximumFractionDigits: 8 });
}

function compactAmount(value: string, maxDecimals = 6): string {
  const trimmed = value.trim();
  if (!/^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(trimmed)) return value;
  const negative = trimmed.startsWith("-") ? "-" : "";
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const [wholePart = "0", fractionPart = ""] = unsigned.split(".");
  const whole = (wholePart || "0").replace(/^0+(?=\d)/, "").replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const fraction = fractionPart.slice(0, maxDecimals).replace(/0+$/, "");
  return `${negative}${whole}${fraction ? `.${fraction}` : ""}`;
}

function AssetIcon({ asset, size = 42 }: { asset: SwapAsset; size?: number }) {
  return (
    <span className="relative shrink-0" style={{ width: size, height: size }}>
      <Image src={getInlineTokenIcon(asset.symbol, asset.icon)} alt="" width={size} height={size} unoptimized loading="eager" decoding="async" className="size-full rounded-full object-cover shadow-xs" />
      <span className={cn("absolute -bottom-0.5 -right-0.5 grid place-items-center overflow-hidden rounded-full border-2 border-card bg-card", size <= 30 ? "size-3.5" : "size-4")}>
        <Image src={BASE_BADGE_ICON_DATA_URI} alt="" width={14} height={14} unoptimized loading="eager" decoding="async" className="size-full object-cover" />
      </span>
    </span>
  );
}

function AssetPill({ asset, open, onClick, placeholder }: { asset: SwapAsset | null; open: boolean; onClick: () => void; placeholder: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex-1 min-w-0 h-11 px-3 sm:px-3.5 rounded-full border flex items-center justify-between gap-1.5 sm:gap-2 transition-all cursor-pointer",
        open
          ? "border-primary/80 bg-slate-100 dark:bg-slate-800 ring-2 ring-primary/20"
          : "border-border/80 bg-slate-50 dark:bg-secondary hover:bg-slate-100 dark:hover:bg-accent"
      )}
    >
      <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
        {asset ? (
          <Image src={getInlineTokenIcon(asset.symbol, asset.icon)} alt={bareTickerOf(asset.symbol)} width={20} height={20} unoptimized loading="eager" decoding="async" className="size-5 rounded-full object-cover shrink-0" />
        ) : null}
        <span className="text-[12.5px] sm:text-[13.5px] font-semibold text-foreground truncate">{asset ? asset.symbol : placeholder}</span>
      </div>
      <ChevronDown className={cn("size-3 sm:size-3.5 text-muted-foreground shrink-0 transition-transform duration-150", open && "rotate-180")} />
    </button>
  );
}

function DetailRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 text-[12px] sm:text-[13px]">
      <span className="shrink-0 font-medium text-muted-foreground">{label}</span>
      <span className="min-w-0 truncate text-right font-semibold fazer-num text-foreground">{value}</span>
    </div>
  );
}

export function SwapView(props: { active?: boolean; onClose?: () => void; onStepChange?: (step: SwapStep) => void }) {
  const [mode] = useNetworkMode();
  const user = useSyncExternalStore(onActiveUserChange, getActiveUserId, () => null);
  // Do not expose a guest picker that remounts under the first click during session hydration.
  if (!user) return <BlurredHomeSkeleton />;
  return <SwapSession key={`${user}:${mode}`} {...props} />;
}

function SwapSession({ active = true, onClose, onStepChange }: { active?: boolean; onClose?: () => void; onStepChange?: (step: SwapStep) => void }) {
  const [networkMode] = useNetworkMode();
  const pendingKey = useBaseSubmission("swap");
  const submitting = useRef(false);
  const { remote: liveWalletRemote, reload: reloadWallet } = useLiveWallet({ enabled: active, includeMultiChain: false, includeNotifications: false });
  const liveWallet = liveWalletRemote.status === "ready" ? liveWalletRemote.data.wallet : null;
  const { stocks, loading: stocksLoading, reload: reloadStocks } = useTokenizedStocks(active);
  const assets = useMemo(
    () =>
      baseSwapAssets(
        stocks.filter((stock) => !stock.zeroSupply),
        liveWallet ? Number(liveWallet.balance) : 0,
        {
          balance: liveWallet?.ethBalance ? Number(liveWallet.ethBalance) : 0,
          price: liveWallet?.ethPrice ?? 0,
        },
      ),
    [stocks, liveWallet],
  );

  const [step, setStep] = useState<Step>("entry");
  const [swapPhase, setSwapPhase] = useState<"verifying" | "executing" | "leg2">("verifying");
  const [executeError, setExecuteError] = useState<string | null>(null);
  const [preflight, setPreflight] = useState<{
    route: "PAYMASTER_TOKEN_DEDUCT" | "USER_NATIVE_ETH" | "INSUFFICIENT_GAS";
    canExecute: boolean;
    displayFee: string;
    message: string | null;
    forQuoteToken: string;
  } | null>(null);
  const [receiveOpen, setReceiveOpen] = useState(false);
  const renderReceive = useLazyMount(receiveOpen);
  const onAnotherSite = useOnAnotherSite();
  const [confirmEl, setConfirmEl] = useState<HTMLDivElement | null>(null);
  const { plain: confirmPlain } = useInPlainView(confirmEl, onAnotherSite);
  const confirmBlocked = onAnotherSite && !confirmPlain;
  // Every execution needs a fresh approval (passkey/PIN/password) bound to this exact swap - the
  // same FloatingApprovalSheet flow the vault actions and send wizard use.
  const swapApprover = useApproval({ passkeyOnly: onAnotherSite });
  const [preflightNonce, setPreflightNonce] = useState(0);
  const [selector, setSelector] = useState<SelectorSide>(null);
  const [assetQuery, setAssetQuery] = useState("");
  const [sellSymbol, setSellSymbol] = useState<string | null>(null);
  const [buySymbol, setBuySymbol] = useState<string | null>(null);
  const [draftLoaded, setDraftLoaded] = useState(false);
  const [inFlight, setInFlight] = useState<InFlightTxState | null>(null);
  const [amount, setAmount] = useState("");
  const [quote, setQuote] = useState<SwapQuote | null>(null);
  const [customSlippageBps, setCustomSlippageBps] = useState<number | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [countdown, setCountdown] = useState(15);
  // AFK auto-pause: silent quote refreshes cost upstream API calls, so after several refresh
  // rounds without a single user gesture the loop pauses behind a small continue sheet.
  const [quotePaused, setQuotePaused] = useState(false);
  const idleRoundsRef = useRef(0);
  const [showOptions, setShowOptions] = useState(false);
  const [routeExpanded, setRouteExpanded] = useState(false);
  const [result, setResult] = useState<null | { txHash: string; explorerUrl?: string; sellAmount: string; buyAmount: string; sellToken: string; buyToken: string; provider?: string; routeDisplay?: string; networkFee?: string; fazerFee?: string }>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Manage Assets visibility governs the picker list; `assets` stays unfiltered so a draft
  // carrying an already-selected symbol still resolves it.
  const { isVisible: isAssetVisible } = useAssetVisibility();
  const { entries: catalogEntries } = useTokenizedStockCatalog(active);
  const defaultEnabledBySymbol = useMemo(() => {
    const map = new Map<string, boolean>();
    for (const entry of catalogEntries) {
      if (typeof entry.symbol === "string") map.set(entry.symbol.toUpperCase(), Boolean(entry.defaultEnabled));
    }
    return map;
  }, [catalogEntries]);
  const pickerAssets = useMemo(
    () => filterAndSortSwapAssets(assets, { isVisible: isAssetVisible, defaultEnabledBySymbol, query: assetQuery }),
    [assets, isAssetVisible, defaultEnabledBySymbol, assetQuery],
  );
  const closeSelector = useCallback(() => {
    setSelector(null);
    setAssetQuery("");
  }, []);
  const toggleSelector = useCallback((side: "sell" | "buy") => {
    setSelector((current) => (current === side ? null : side));
    setAssetQuery("");
  }, []);
  useEffect(() => {
    if (!selector) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeSelector();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selector, closeSelector]);
  const refreshRef = useRef<number | null>(null);

  // Restore an unfinished draft (including a crashed in-flight swap) once, on mount.
  useEffect(() => {
    const draft = readFlowState<{
      sellSymbol?: string | null;
      buySymbol?: string | null;
      amount?: string;
      step?: Step;
      inFlight?: InFlightTxState | null;
      result?: { txHash: string; explorerUrl?: string; sellAmount: string; buyAmount: string; sellToken: string; buyToken: string; provider?: string; routeDisplay?: string; networkFee?: string; fazerFee?: string } | null;
    }>(swapFlowKey(networkMode));
    if (draft) {
      /* eslint-disable react-hooks/set-state-in-effect -- one-time draft restore on mount */
      if (draft.sellSymbol) setSellSymbol(draft.sellSymbol);
      if (draft.buySymbol) setBuySymbol(draft.buySymbol);
      if (draft.amount) setAmount(draft.amount);
      if (draft.inFlight?.status === "pending") {
        setInFlight(draft.inFlight);
      } else {
        if (draft.step === "review" || draft.step === "entry") setStep(draft.step);
        if (draft.result) setResult(draft.result);
      }
      /* eslint-enable react-hooks/set-state-in-effect */
    }

    setDraftLoaded(true);

  }, [networkMode]);

  // Persist the draft whenever it meaningfully changes.
  useEffect(() => {
    if (!draftLoaded) return;
    writeFlowState(swapFlowKey(networkMode), { sellSymbol, buySymbol, amount, step, inFlight, result });
  }, [draftLoaded, sellSymbol, buySymbol, amount, step, inFlight, result, networkMode]);

  const sellAsset = assets.find((asset) => asset.symbol === sellSymbol) ?? null;
  const buyAsset = assets.find((asset) => asset.symbol === buySymbol) ?? null;
  const numericAmount = Number(amount) || 0;
  const activePreflight = preflight && quote && preflight.forQuoteToken === quote.quoteToken ? preflight : null;
  const isStockToStockSwap = Boolean(sellSymbol && buySymbol && sellSymbol !== "USDC" && buySymbol !== "USDC");
  const reviewRouteDisplay = quote
    ? isStockToStockSwap && quote.provider === "0x"
      ? `${quote.route.display} (2-step settled)`
      : quote.route.display
    : "";
  const sellAmountUsd = numericAmount * (sellAsset?.price ?? 0);
  // One effective loss number for the review screen: verified lossPct when the quote carries it,
  // else negative NAV deviation, else the venue-reported impact - null when nothing is verified.
  const effectiveLossPct =
    quote?.lossPct != null && Number.isFinite(quote.lossPct)
      ? quote.lossPct
      : quote?.navDeviationPct != null && quote.navDeviationPct < 0
        ? Math.abs(quote.navDeviationPct)
        : quote?.priceImpactPct != null && Number.isFinite(Number(quote.priceImpactPct))
          ? Number(quote.priceImpactPct)
          : null;
  const quoteBuyNum = quote ? Number(quote.buyAmount) : 0;
  const isHardBlocked = Boolean(
    quote && (
      quote.blockedReason ||
      !Number.isFinite(quoteBuyNum) ||
      quoteBuyNum <= 0 ||
      (effectiveLossPct != null && effectiveLossPct >= SWAP_HARD_BLOCK_LOSS_PCT)
    ),
  );
  const showDeviationWarning = !isHardBlocked && effectiveLossPct != null && effectiveLossPct >= NAV_DEVIATION_WARN_PCT;
  const deviationSeverity: "warn" | "high" =
    effectiveLossPct != null && effectiveLossPct >= NAV_DEVIATION_HIGH_PCT ? "high" : "warn";
  const belowMinSwap = Boolean(sellAsset && buyAsset && numericAmount > 0 && sellAsset.price > 0 && sellAmountUsd < MIN_SWAP_AMOUNT_USD);
  const amountValid = numericAmount > 0 && sellAsset !== null && buyAsset !== null && numericAmount <= sellAsset.balance + 1e-9;

  const invalidateQuote = () => {
    abortRef.current?.abort();
    setQuoteLoading(false);
    setQuote(null);
    setQuoteError(null);
  };

  const chooseAsset = (symbol: string) => {
    if (!selector) return;
    if (selector === "sell") {
      setExecuteError(null);
      if (symbol === buySymbol) setBuySymbol(sellSymbol);
      setSellSymbol(symbol);
    } else {
      if (symbol === sellSymbol) setSellSymbol(buySymbol);
      setBuySymbol(symbol);
    }
    setSelector(null);
    setAssetQuery("");
    invalidateQuote();
  };

  const flip = () => {
    const currentSell = sellSymbol;
    setExecuteError(null);
    setSellSymbol(buySymbol);
    setBuySymbol(currentSell);
    setSelector(null);
    invalidateQuote();
  };

  const effectiveSlippageBps = customSlippageBps ?? defaultSwapSlippageBps(sellSymbol, buySymbol);

  const fetchQuote = useCallback(async (silent = false) => {
    if (!numericAmount || !sellSymbol || !buySymbol || sellSymbol === buySymbol || belowMinSwap) return null;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    if (!silent) setQuoteLoading(true);
    setQuoteError(null);
    try {
      const params = new URLSearchParams({ sellToken: sellSymbol, buyToken: buySymbol, sellAmount: amount, slippageBps: String(effectiveSlippageBps) });
      const res = await fetch(`/api/swap/quote?${params}`, {
        cache: "no-store",
        signal: controller.signal,
        headers: { "x-fazer-network-mode": networkMode },
      });
      const body = await res.json().catch(() => null) as { quote?: SwapQuote; error?: { message?: string } } | null;
      if (controller.signal.aborted) return null;
      if (!res.ok || !body?.quote) throw new Error(body?.error?.message ?? "Couldn't get a swap quote");
      setQuote(body.quote);
      setCountdown(15);
      return body.quote;
    } catch (error) {
      if (!controller.signal.aborted && (error as Error).name !== "AbortError") setQuoteError(error instanceof Error ? error.message : "Couldn't get a swap quote");
      return null;
    } finally {
      if (!controller.signal.aborted) setQuoteLoading(false);
    }
  }, [amount, belowMinSwap, buySymbol, effectiveSlippageBps, networkMode, numericAmount, sellSymbol]);

  useEffect(() => {
    if (step !== "review" || !quote) return;
    let cancelled = false;
    void fetch("/api/gas/preflight", {
      method: "POST",
      credentials: "include",
      cache: "no-store",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ actionType: "swap", spentToken: quote.sellToken, amount: quote.sellAmount }),
    })
      .then(async (res) => {
        if (!res.ok) return;
        const body = (await res.json().catch(() => null)) as {
          route?: "PAYMASTER_TOKEN_DEDUCT" | "USER_NATIVE_ETH" | "INSUFFICIENT_GAS";
          canExecute?: boolean;
          displayFee?: string;
          message?: string | null;
        } | null;
        if (!cancelled && body?.route) {
          setPreflight({
            route: body.route,
            canExecute: body.canExecute !== false,
            displayFee: body.displayFee ?? "Base network gas",
            message: body.message ?? null,
            forQuoteToken: quote.quoteToken,
          });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [step, quote, preflightNonce]);

  // Any real gesture (tap, click, keypress anywhere) proves the user is still present and resets
  // the inactivity counter; the 15s countdown itself never counts as activity.
  useEffect(() => {
    const resetIdle = () => {
      idleRoundsRef.current = 0;
    };
    window.addEventListener("pointerdown", resetIdle, { capture: true });
    window.addEventListener("keydown", resetIdle, { capture: true });
    return () => {
      window.removeEventListener("pointerdown", resetIdle, { capture: true });
      window.removeEventListener("keydown", resetIdle, { capture: true });
    };
  }, []);

  useEffect(() => {
    if (step !== "review" || !quote || quotePaused) return;
    const tick = window.setInterval(() => setCountdown((value) => Math.max(0, value - 1)), 1000);
    refreshRef.current = window.setInterval(() => {
      // Ten silent refreshes without a single gesture means the user walked away: stop the loop
      // (and any in-flight quote/fee fetch) instead of hammering the upstream quote API forever.
      if (idleRoundsRef.current >= SWAP_IDLE_REFRESH_LIMIT) {
        abortRef.current?.abort();
        setQuotePaused(true);
        return;
      }
      idleRoundsRef.current += 1;
      void fetchQuote(true);
    }, 15_000);
    return () => {
      window.clearInterval(tick);
      if (refreshRef.current !== null) window.clearInterval(refreshRef.current);
    };
  }, [fetchQuote, quote, step, quotePaused]);

  const resumeQuotes = useCallback(() => {
    idleRoundsRef.current = 0;
    setQuotePaused(false);
    void fetchQuote(true);
  }, [fetchQuote]);

  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    onStepChange?.(step);
  }, [step, onStepChange]);

  useEffect(() => {
    if (step !== "swapping") return;
    const executingTimer = window.setTimeout(() => setSwapPhase("executing"), 2500);
    const leg2Timer = isStockToStockSwap ? window.setTimeout(() => setSwapPhase("leg2"), 8500) : null;
    return () => {
      window.clearTimeout(executingTimer);
      if (leg2Timer !== null) window.clearTimeout(leg2Timer);
    };
  }, [step, isStockToStockSwap]);

  const review = async () => {
    if (!amountValid || belowMinSwap) return;
    setExecuteError(null);
    // A fresh review always starts a fresh refresh loop - a stale pause never survives it.
    idleRoundsRef.current = 0;
    setQuotePaused(false);
    const next = await fetchQuote(false);
    if (next) setStep("review");
  };

  const reset = () => {
    clearFlowState(swapFlowKey(networkMode));
    setInFlight(null);
    setRouteExpanded(false);
    setSwapPhase("verifying");
    setStep("entry");
    setAmount("");
    invalidateQuote();
    setExecuteError(null);
    setResult(null);
    setSelector(null);
    setCustomSlippageBps(null);
  };

  const execute = async () => {
    const owner = getActiveUserId();
    if (submitting.current || confirmBlocked || !quote || (networkMode === "mainnet" && (!owner || pendingBase("swap")))) return;
    setExecuteError(null);
    abortRef.current?.abort();
    setSwapPhase("verifying");
    setStep("swapping");
    submitting.current = true;
    const pending = beginSwap(`${amount} ${bareTickerOf(sellSymbol ?? "")} -> ${bareTickerOf(buySymbol ?? "")}`);
    const { idempotencyKey } = pending;
    setInFlight(pending);
    writeFlowState(swapFlowKey(networkMode), { sellSymbol, buySymbol, amount, step: "swapping", inFlight: pending, result: null });
    try {
      const body = await swapApprover.run(
        {
          type: "transfer",
          kind: "swap",
          chain: "base",
          recipient: `swap:${bareTickerOf(sellSymbol ?? "")}->${bareTickerOf(buySymbol ?? "")}`,
          // The exact decimal string the server-minted quote carries - never the re-typed input -
          // plus the sell token so the approval hashes the asset's own precision (stocks: 8).
          amount: quote.sellAmount,
          token: quote.sellToken,
          idempotencyKey,
        },
        async (approval: Approval | null) => {
          const res = await fetchWithMfaStepUp("/api/swap/execute", {
            method: "POST",
            headers: { "content-type": "application/json", "x-fazer-network-mode": networkMode },
            body: JSON.stringify({
              quoteToken: quote.quoteToken,
              idempotencyKey,
              ...(activePreflight && activePreflight.route !== "INSUFFICIENT_GAS" ? { gasRoute: activePreflight.route } : {}),
              ...(onAnotherSite ? { onAnotherSite: true } : {}),
              ...(approval ?? {}),
            }),
          }, "swap", "Confirm Swap");
          const parsed = await res.json().catch(() => null) as {
            error?: { code?: string; message?: string };
            status?: string;
            userOpHash?: string;
            stage?: string;
            txHash?: string;
            explorerUrl?: string;
            sellAmount?: string;
            buyAmount?: string;
            sellToken?: string;
            buyToken?: string;
            provider?: string;
            routeDisplay?: string;
          } | null;
          if (res.ok && isConfirming(res.status, parsed)) {
            rememberBase("swap", owner, { idempotencyKey, userOpHash: parsed?.userOpHash, stage: parsed?.stage });
            return { ...parsed, status: "pending_confirmation" };
          }
          if (res.ok && parsed?.status === "partial") return parsed;
          if (!res.ok || !parsed?.txHash) {
            const code = (parsed?.error?.code ?? "INTERNAL") as ApiError["code"];
            throw new ApiError(res.status, code, parsed?.error?.message ?? "Swap couldn't be completed");
          }
          return parsed;
        },
      );
      if (body?.status === "pending_confirmation") {
        setStep("entry");
        return;
      }
      if (body?.status === "partial") {
        reset();
        toast.info("Step 1 completed. Check your USDC balance. Step 2 was not submitted.");
        return;
      }
      if (!body?.txHash) throw new Error("Swap couldn't be completed");
      setInFlight({ ...pending, status: "confirmed", txHash: body.txHash });
      clearFlowState(swapFlowKey(networkMode));
      setResult({
        txHash: body.txHash,
        explorerUrl: body.explorerUrl,
        sellAmount: body.sellAmount ?? quote.sellAmount,
        buyAmount: body.buyAmount ?? quote.buyAmount,
        sellToken: body.sellToken ?? quote.sellToken,
        buyToken: body.buyToken ?? quote.buyToken,
        provider: body.provider,
        routeDisplay: body.routeDisplay,
        networkFee: activePreflight?.displayFee ?? "Base network gas",
        fazerFee: quote.fazerFeeUsd ? `0.05% ($${quote.fazerFeeUsd})` : "0.05%",
      });
      setStep("success");
      dispatchNotificationsChanged();
      window.dispatchEvent(new Event(TOKENIZED_STOCKS_CHANGED_EVENT));
      notifyAssetActivityChanged();
      void reloadStocks();
      void reloadWallet();
      toast.success("Swap completed");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Swap couldn't be completed";
      setInFlight((current) => (current ? { ...current, status: "failed" } : current));
      setExecuteError(message);
      toast.error(message);
      idleRoundsRef.current = 0;
      setQuotePaused(false);
      setStep("review");
      void fetchQuote(true);
    } finally {
      submitting.current = false;
    }
  };

  const clearDraft = () => {
    clearFlowState(swapFlowKey(networkMode));
    setSellSymbol(null);
    setBuySymbol(null);
    setAmount("");
    invalidateQuote();
    setSelector(null);
  };

  const closeOrReset = () => {
    reset();
    onClose?.();
  };

  // The approval sheet must stay mounted across step changes: execute() switches to
  // "swapping" before the passkey ask fires, so rendering it only inside "review" left
  // the passkey prompt invisible. One element, included in every step's return.
  const approvalUi = <FloatingApprovalSheet approver={swapApprover} />;

  if (pendingKey) return <BaseSubmission kind="swap" idempotencyKey={pendingKey} onClose={reset} />;

  if (inFlight?.status === "pending" && step !== "swapping") {
    return <><InFlightRecoveryCard inFlight={inFlight} onReset={reset} />{approvalUi}</>;
  }

  if (step === "swapping") {
    return (<>
      <div className="flex min-h-[420px] flex-col items-center justify-center py-12 text-center">
        <div className="w-full max-w-[332px] rounded-[24px] bg-muted/45 dark:bg-white/[0.04] border border-border/70 px-4 py-5">
          <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3">
            <div className="flex min-w-0 flex-col items-center">
              {sellAsset ? <AssetIcon asset={sellAsset} size={46} /> : null}
              <span className="mt-2 text-[14px] font-bold text-foreground leading-tight">{sellSymbol ?? "Token"}</span>
              <span className="mt-0.5 text-[12px] font-medium text-muted-foreground fazer-num truncate max-w-full">
                {compactAmount(quote?.sellAmount ?? amount, 6)} {bareTickerOf(sellSymbol ?? "")}
              </span>
            </div>
            <div className="flex flex-col items-center justify-center">
              <div className="relative w-14 sm:w-16 h-1.5 rounded-full bg-border/80 overflow-hidden">
                <motion.div className="h-full w-6 rounded-full bg-theme-btn" animate={{ x: [-24, 64] }} transition={{ duration: 1.35, repeat: Infinity, ease: "easeInOut" }} />
              </div>
              <ArrowRight className="mt-1.5 size-3.5 text-muted-foreground" aria-hidden="true" />
            </div>
            <div className="flex min-w-0 flex-col items-center">
              {buyAsset ? <AssetIcon asset={buyAsset} size={46} /> : null}
              <span className="mt-2 text-[14px] font-bold text-foreground leading-tight">{buySymbol ?? "Token"}</span>
              <span className="mt-0.5 text-[12px] font-medium text-muted-foreground fazer-num truncate max-w-full">
                {quote?.buyAmount ? `~${compactAmount(quote.buyAmount, 6)} ${bareTickerOf(buySymbol ?? "")}` : buySymbol}
              </span>
            </div>
          </div>
        </div>
        <h2 className="mt-6 text-[19px] font-bold tracking-tight text-foreground">
          {sellSymbol && buySymbol ? `Swapping ${bareTickerOf(sellSymbol ?? "")} for ${bareTickerOf(buySymbol ?? "")}` : "Swapping"}
        </h2>
        <p className="mt-1.5 text-[13px] text-muted-foreground max-w-[300px]">
          {swapPhase === "verifying"
            ? "Confirm verification and keep this sheet open"
            : swapPhase === "leg2"
              ? `Step 2 of 2 · Buying ${bareTickerOf(buySymbol ?? "")}`
              : isStockToStockSwap
                ? "Step 1 of 2 · Settling via USDC"
                : "Executing on Base"}
        </p>
      </div>
      {approvalUi}
    </>);
  }

  if (step === "success" && result) {
    return (<>
      <div className="flex flex-1 flex-col py-1">
        <div className="flex-1 min-h-0 overflow-y-auto thin-scrollbar py-1">
          <FazerReceiptCard
            title="Swap Successful"
            subtitle={`${amountText(result.sellAmount)} ${result.sellToken} → ${amountText(result.buyAmount)} ${result.buyToken}`}
            network={{ name: "Base", icon: "/brand/base.svg" }}
            networkFee={result.networkFee ?? activePreflight?.displayFee ?? "Base network gas"}
            fazerFee={result.fazerFee ?? "0.05%"}
            txHash={{ hash: result.txHash, explorerUrl: result.explorerUrl }}
            expandedRows={[
              { label: "Sold", value: `${amountText(result.sellAmount)} ${result.sellToken}` },
              { label: "Received", value: `${amountText(result.buyAmount)} ${result.buyToken}` },
              { label: "Route", value: result.routeDisplay ?? quote?.route.display ?? "Jumper / LI.FI" },
            ]}
            onDone={closeOrReset}
            doneLabel="Done"
            secondaryAction={{ label: "Swap Again", onClick: reset }}
            hideActions
          />
        </div>
        <WizardFooter className="px-0 sm:px-0">
          <FazerReceiptActions
            onDone={closeOrReset}
            doneLabel="Done"
            secondaryAction={{ label: "Swap Again", onClick: reset }}
          />
        </WizardFooter>
      </div>
      {approvalUi}
    </>);
  }

  if (step === "review") {
    return (
      <div className="flex flex-1 flex-col pt-1">
        <div className="mb-3 flex items-center justify-between">
          <button type="button" onClick={() => { setRouteExpanded(false); setStep("entry"); }} className="inline-flex cursor-pointer items-center gap-1.5 text-[13px] font-semibold text-muted-foreground hover:text-foreground">
            <ArrowLeft className="size-4" /> Back
          </button>
          <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-muted-foreground">
            {quoteLoading ? <RotateCw className="size-3.5 animate-spin" /> : null}Refresh {countdown}s
          </span>
        </div>
        <h2 className="text-center text-[20px] font-bold tracking-tight text-foreground">Review Swap</h2>
        <div className="mt-4 rounded-[22px] border border-border/80 bg-muted/35 px-3.5 py-3.5 sm:p-4 dark:bg-white/[0.035]">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[10.5px] sm:text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">You sell</p>
              <div className="mt-2 flex items-center gap-2.5">
                {sellAsset ? <AssetIcon asset={sellAsset} size={28} /> : null}
                <div>
                  <p className="whitespace-nowrap text-[14px] sm:text-[16px] font-bold tracking-tight fazer-num text-foreground">{quote ? compactAmount(quote.sellAmount, 6) : compactAmount(amount, 6)} {bareTickerOf(sellSymbol ?? "")}</p>
                  <p className="text-[11px] sm:text-[12px] text-muted-foreground">${money(numericAmount * (sellAsset?.price ?? 0))}</p>
                </div>
              </div>
            </div>
            <ArrowRight className="size-4 shrink-0 text-muted-foreground" />
            <div className="min-w-0 text-right">
              <p className="text-[10.5px] sm:text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">You receive</p>
              <div className="mt-2 flex items-center justify-end gap-2.5">
                <div>
                  <p className="whitespace-nowrap text-[14px] sm:text-[16px] font-bold tracking-tight fazer-num text-foreground">{quote ? compactAmount(quote.buyAmount, 6) : "-"} {bareTickerOf(buySymbol ?? "")}</p>
                  <p className="text-[11px] sm:text-[12px] text-muted-foreground">
                    {quote?.buyUsd != null && Number.isFinite(Number(quote.buyUsd)) && Number(quote.buyUsd) > 0
                      ? `~$${money(Number(quote.buyUsd))}`
                      : quote && buyAsset && buyAsset.price > 0
                        ? `~$${money(Number(quote.buyAmount) * buyAsset.price)}`
                        : "Estimated"}
                  </p>
                </div>
                {buyAsset ? <AssetIcon asset={buyAsset} size={28} /> : null}
              </div>
            </div>
          </div>
        </div>
        <div className="mt-3 space-y-2.5 rounded-[24px] border border-border/80 bg-card p-3.5 sm:p-4">
          {quoteLoading && !quote ? (
            <><Skeleton className="h-4 w-full rounded-full" /><Skeleton className="h-4 w-4/5 rounded-full" /><Skeleton className="h-4 w-3/5 rounded-full" /></>
          ) : quote ? (
            <>
              <div>
                <button
                  type="button"
                  aria-expanded={routeExpanded}
                  onClick={() => setRouteExpanded((v) => !v)}
                  className="w-full flex items-center justify-between gap-3 text-[12px] sm:text-[13px] cursor-pointer text-left"
                >
                  <span className="shrink-0 font-medium text-muted-foreground">Route</span>
                  <span className="flex min-w-0 items-center justify-end gap-1 font-semibold text-foreground">
                    <span className="truncate">{reviewRouteDisplay}</span>
                    <ChevronDown className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform duration-150", routeExpanded && "rotate-180")} />
                  </span>
                </button>
                <AnimatePresence initial={false}>
                  {routeExpanded ? (
                    <motion.div
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: "auto", opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                      className="overflow-hidden"
                    >
                      <div className="mt-2 rounded-[14px] bg-muted/45 px-3 py-2 text-[11.5px] dark:bg-white/[0.04]">
                        <p className="font-medium text-foreground">{quote.route.display}</p>
                        {quote.provider ? <p className="mt-0.5 text-muted-foreground">Provider: {quote.provider}</p> : null}
                        {quote.estimatedGasUsd ? <p className="mt-0.5 text-muted-foreground">Est. gas: ${quote.estimatedGasUsd}</p> : null}
                        {quote.route.sources.length > 0 ? (
                          <p className="mt-0.5 text-muted-foreground">Sources: {quote.route.sources.join(", ")}</p>
                        ) : null}
                      </div>
                    </motion.div>
                  ) : null}
                </AnimatePresence>
              </div>
              <DetailRow label="Rate" value={`1 ${quote.sellToken} ≈ ${compactAmount(quote.rate, 6)} ${quote.buyToken}`} />
              <DetailRow label="Fazer Fee" value={`0.05% · $${quote.fazerFeeUsd}`} />
              <DetailRow label="Network Fee" value={<span className="text-success">{activePreflight ? activePreflight.displayFee : "Checking gas..."}</span>} />
              <DetailRow label="Min. received" value={`${compactAmount(quote.minBuyAmount, 6)} ${quote.buyToken}`} />
            </>
          ) : <p className="text-[13px] text-destructive">{quoteError ?? "Quote unavailable"}</p>}
        </div>
        {showDeviationWarning && effectiveLossPct != null ? (
          <p
            role="alert"
            className={cn(
              "mt-3 px-1 text-center text-[12.5px] font-medium leading-snug",
              deviationSeverity === "high" ? "text-destructive" : "text-amber-600 dark:text-amber-400",
            )}
          >
            {deviationSeverity === "high" ? "High" : "Elevated"} price impact ({effectiveLossPct.toFixed(1)}%) - verify output before confirming.
          </p>
        ) : null}
        {isHardBlocked ? (
          <p role="alert" className="mt-3 px-1 text-center text-[12.5px] font-semibold text-destructive">
            {quote?.blockedReason ?? "Swap unavailable - price impact too high."}
          </p>
        ) : null}
        <button type="button" onClick={() => setShowOptions((v) => !v)} className="mt-3 flex w-full cursor-pointer items-center justify-between rounded-[18px] bg-muted/45 px-4 py-3 text-left dark:bg-white/[0.04]">
          <span className="text-[13px] font-semibold text-foreground">Additional Options</span>
          {showOptions ? <ChevronUp className="size-4 text-muted-foreground" /> : <ChevronDown className="size-4 text-muted-foreground" />}
        </button>
        <AnimatePresence initial={false}>
          {showOptions ? (
            <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
              <div className="mt-2 space-y-2 rounded-[18px] border border-border/70 p-4">
                <div className="flex items-center justify-between">
                  <span className="text-[12.5px] text-muted-foreground">Slippage tolerance</span>
                  <div className="flex items-center gap-1">
                    {[50, 100, 200].map((bps) => (
                      <button
                        key={bps}
                        type="button"
                        onClick={() => setCustomSlippageBps(bps === defaultSwapSlippageBps(sellSymbol, buySymbol) ? null : bps)}
                        className={`h-6 min-w-11 rounded-full px-2 text-[11px] font-semibold transition-all cursor-pointer ${
                          effectiveSlippageBps === bps
                            ? "bg-theme-btn text-white"
                            : "bg-muted/70 text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        {(bps / 100).toFixed(1)}%
                      </button>
                    ))}
                  </div>
                </div>
                <DetailRow label="Price impact" value={quote?.priceImpactPct != null ? `${quote.priceImpactPct}%` : "Unavailable"} />
              </div>
            </motion.div>
          ) : null}
        </AnimatePresence>
        {activePreflight?.route === "INSUFFICIENT_GAS" && activePreflight.message ? (
          <p className="mt-3 text-center text-[13px] font-medium text-destructive">
            {activePreflight.message}
            <button type="button" onClick={() => setReceiveOpen(true)} className="underline font-semibold ml-1 cursor-pointer">Receive ETH</button>
          </p>
        ) : executeError ? (
          <p className="mt-3 text-center text-[13px] font-medium text-destructive">{executeError}</p>
        ) : quoteError ? (
          <p className="mt-3 text-center text-[13px] font-medium text-destructive">{quoteError}</p>
        ) : null}
        <div ref={setConfirmEl} className="mt-auto pt-5">
          {isHardBlocked ? (
            <button type="button" onClick={() => { setRouteExpanded(false); setStep("entry"); }} className="h-12 w-full cursor-pointer rounded-full bg-muted text-[15px] font-bold text-foreground transition-all hover:bg-muted/80 active:scale-[0.98]">
              Back to Edit
            </button>
          ) : (
            <button type="button" disabled={!quote || quoteLoading || !activePreflight || !activePreflight.canExecute || confirmBlocked} onClick={() => void execute()} className="h-12 w-full cursor-pointer rounded-full bg-theme-btn text-[15px] font-bold text-white shadow-sm transition-all hover:opacity-90 active:scale-[0.98] disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50">
              Confirm Swap
            </button>
          )}
        </div>
        {renderReceive ? (
          <ReceiveDrawer
            isOpen={receiveOpen}
            onClose={() => {
              setReceiveOpen(false);
              setPreflightNonce((n) => n + 1);
            }}
            zIndex="z-[70]"
          />
        ) : null}
        {approvalUi}
        <DrawerPortal isOpen={quotePaused} onClose={resumeQuotes} zIndex="z-[120]">
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Quotes paused"
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
            className="relative z-10 w-full max-w-lg rounded-t-[28px] border-t border-border bg-card shadow-2xl"
          >
            <div className="mx-auto mt-3 h-1.5 w-11 shrink-0 rounded-full bg-muted-foreground/25" aria-hidden="true" />
            <div className="flex flex-col items-center px-6 pt-4 pb-[max(24px,env(safe-area-inset-bottom))] text-center">
              <div className="flex items-center gap-2.5">
                <FazerMark className="size-7" />
                <h2 className="text-[17px] font-bold tracking-tight text-foreground">Quotes paused</h2>
              </div>
              <p className="mt-2.5 max-w-xs text-[13.5px] leading-relaxed text-muted-foreground">
                Looks like you stepped away - your quotes dozed off too. Tap Continue and they will pick up right where you left off.
              </p>
              <button
                type="button"
                onClick={resumeQuotes}
                className="mt-5 h-11 w-full max-w-xs cursor-pointer rounded-full bg-theme-btn text-[15px] font-bold text-white shadow-sm transition-all hover:opacity-90 active:scale-[0.98]"
              >
                Continue
              </button>
            </div>
          </motion.div>
        </DrawerPortal>
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col pt-1">
      <div className="relative flex shrink-0 items-center justify-between gap-1.5 sm:gap-2">
        <AssetPill asset={sellAsset} open={selector === "sell"} placeholder="From" onClick={() => toggleSelector("sell")} />
        <button type="button" onClick={flip} aria-label="Flip assets" className="p-1.5 -mx-0.5 rounded-full text-muted-foreground hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-foreground cursor-pointer group active:scale-90 transition-all shrink-0">
          <ArrowRight className="size-4 transition-transform duration-300 ease-in-out group-hover:rotate-180" />
        </button>
        <AssetPill asset={buyAsset} open={selector === "buy"} placeholder="To" onClick={() => toggleSelector("buy")} />
      </div>

      {/* Canonical FAZER_WIZARD asset picker: the only From/To selector surface. */}
      <DrawerPortal isOpen={selector !== null} onClose={closeSelector}>
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label={selector === "sell" ? "Swap From" : "Swap To"}
          initial={{ y: "100%" }}
          animate={{ y: 0 }}
          exit={{ y: "100%" }}
          transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
          className="w-full max-w-lg max-h-[82dvh] rounded-t-[36px] bg-card border-t border-x border-border shadow-xl flex flex-col overflow-hidden"
        >
          <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />
          <div className="relative flex items-center justify-center px-12 pt-3 pb-1 shrink-0">
            <h2 className="text-[16px] font-semibold tracking-tight text-foreground">
              {selector === "sell" ? "Swap From" : "Swap To"}
            </h2>
            <button
              type="button"
              onClick={closeSelector}
              aria-label="Close"
              className="absolute right-4 top-1/2 -translate-y-1/2 size-8 rounded-full bg-muted/70 hover:bg-muted text-muted-foreground hover:text-foreground flex items-center justify-center transition-colors cursor-pointer"
            >
              <X className="size-4" />
            </button>
          </div>
          <div className="px-4 sm:px-5 pt-3 pb-2 shrink-0">
            <div className="flex items-center gap-2 rounded-full bg-muted/60 border border-border/70 px-3.5 py-2">
              <Search className="size-4 text-muted-foreground shrink-0" />
              <input
                type="text"
                value={assetQuery}
                onChange={(e) => setAssetQuery(e.target.value)}
                placeholder="Search assets"
                aria-label="Search assets"
                className="flex-1 min-w-0 bg-transparent text-[14px] text-foreground placeholder:text-muted-foreground outline-none"
              />
              {assetQuery ? (
                <button
                  type="button"
                  onClick={() => setAssetQuery("")}
                  aria-label="Clear search"
                  className="size-5 rounded-full bg-muted hover:bg-muted/80 text-muted-foreground flex items-center justify-center cursor-pointer shrink-0"
                >
                  <X className="size-3" />
                </button>
              ) : null}
            </div>
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain touch-pan-y no-scrollbar px-3 sm:px-4 pb-[max(24px,env(safe-area-inset-bottom))] space-y-1">
            {pickerAssets.map((asset) => {
              const activeHere = asset.symbol === (selector === "sell" ? sellSymbol : buySymbol);
              return (
                <button
                  key={bareTickerOf(asset.symbol)}
                  type="button"
                  onClick={() => chooseAsset(asset.symbol)}
                  className={cn(
                    "w-full flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-2xl text-left transition-colors cursor-pointer",
                    activeHere ? "bg-primary/10" : "hover:bg-muted/60",
                  )}
                >
                  <span className="flex items-center gap-2.5 min-w-0 overflow-hidden">
                    <Image src={getInlineTokenIcon(asset.symbol, asset.icon)} alt={bareTickerOf(asset.symbol)} width={32} height={32} unoptimized loading="eager" decoding="async" className="size-8 rounded-full object-cover shrink-0" />
                    <span className="min-w-0">
                      <span className="flex items-center gap-1.5">
                        <span className="text-[14px] font-bold text-foreground">{bareTickerOf(asset.symbol)}</span>
                        {activeHere ? <Check className="size-3.5 text-primary shrink-0" /> : null}
                      </span>
                      <span className="block text-[12px] text-muted-foreground truncate">{asset.name}</span>
                    </span>
                  </span>
                  <span className="shrink-0 text-right">
                    <span className="block text-[13px] font-semibold fazer-num text-foreground">{formatStockAmount(asset.balance)} {bareTickerOf(asset.symbol)}</span>
                    <span className="block text-[11.5px] text-muted-foreground fazer-num">
                      {asset.balance > 0 ? `$${money(asset.balance * asset.price)}` : asset.price > 0 ? `$${money(asset.price)}` : "-"}
                    </span>
                  </span>
                </button>
              );
            })}
            {pickerAssets.length === 0 ? (
              <p className="py-10 text-center text-[13px] text-muted-foreground">No matching assets</p>
            ) : null}
          </div>
        </motion.div>
      </DrawerPortal>
      <div className="my-auto flex flex-col items-center justify-center py-5 text-center md:my-0 md:mt-5 md:py-0">
        <div className="inline-flex max-w-full items-baseline justify-center gap-1.5 overflow-hidden">
          <span className="truncate text-[54px] font-light leading-none tracking-tight text-foreground sm:text-[62px]">{amount || "0"}</span>
          {sellSymbol ? <span className="text-[18px] font-semibold text-muted-foreground">{bareTickerOf(sellSymbol ?? "")}</span> : null}
        </div>
        {!sellAsset || !buyAsset ? (
          <p className="mt-1 text-[13px] text-muted-foreground">Select tokens to swap</p>
        ) : (
          <p className="mt-1 text-[13px] text-muted-foreground">${money(numericAmount * (sellAsset?.price ?? 0))} · Balance {sellAsset ? formatStockAmount(sellAsset.balance) : "0"} {bareTickerOf(sellSymbol ?? "")}</p>
        )}
        {sellAsset && numericAmount > sellAsset.balance + 1e-9 ? <p className="mt-1 text-[13px] font-medium text-destructive">Insufficient {bareTickerOf(sellSymbol ?? "")} balance</p> : null}
      </div>
      <div className="mt-auto pt-2 md:mt-4 md:pt-0">
        <NumericKeypad
          value={amount}
          onChange={(next) => { setExecuteError(null); invalidateQuote(); setAmount(next); }}
          balance={sellAsset ? (sellAsset.symbol === "ETH" ? Math.max(0, sellAsset.balance - ETH_SEND_GAS_BUFFER) : sellAsset.balance) : 0}
          decimals={sellAsset ? Math.min(sellAsset.decimals, 8) : 8}
          disabled={!sellAsset || !buyAsset}
          compact
        />
        {sellSymbol || buySymbol || amount ? (
          <button type="button" onClick={clearDraft} className="mt-2 w-full cursor-pointer text-center text-[12px] font-medium text-muted-foreground hover:text-foreground transition-colors">
            Clear
          </button>
        ) : null}
        {quoteError ? (
          <p role="alert" className="mt-2 text-center text-[13px] font-medium text-destructive">
            {quoteError}
          </p>
        ) : null}
        <button type="button" disabled={!amountValid || belowMinSwap || quoteLoading || stocksLoading} onClick={() => void review()} className="mt-4 h-12 w-full cursor-pointer rounded-full bg-theme-btn text-[15px] font-bold text-white shadow-sm transition-all hover:opacity-90 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50">
        {belowMinSwap ? `Minimum swap is ${MIN_SWAP_AMOUNT_USD.toFixed(2)}` : quoteLoading ? <span className="inline-flex items-center gap-2"><RotateCw className="size-4 animate-spin" /> Getting Quote</span> : "Review Swap"}
        </button>
      </div>
      {approvalUi}
    </div>
  );
}

/** Recovery card for a swap that was in flight when the sheet closed or the browser crashed. */
function InFlightRecoveryCard({ inFlight, onReset }: { inFlight: InFlightTxState; onReset: () => void }) {
  const receipt = useTxReceiptPoller(inFlight.txHash, Boolean(inFlight.txHash));
  const effective = inFlight.txHash ? receipt.status : "pending";
  const explorerUrl = inFlight.txHash ? `https://basescan.org/tx/${inFlight.txHash}` : undefined;

  return (
    <div className="flex min-h-[420px] flex-col items-center justify-center py-12 text-center">
      <div className="grid size-16 place-items-center rounded-full bg-muted/70 text-foreground">
        {effective === "pending" ? <RotateCw className="size-7 animate-spin" /> : effective === "confirmed" ? <ArrowRight className="size-7 text-success" /> : <RotateCw className="size-7 text-destructive" />}
      </div>
      <h2 className="mt-4 text-[20px] font-bold tracking-tight text-foreground">
        {effective === "confirmed" ? "Swap confirmed" : effective === "failed" ? "Swap failed" : "Confirming on Base..."}
      </h2>
      <p className="mt-1 text-[13px] text-muted-foreground">{inFlight.summary}</p>
      {explorerUrl ? (
        <a href={explorerUrl} target="_blank" rel="noreferrer" className="mt-3 text-[13px] font-medium text-link underline-offset-4 hover:underline">
          View on Basescan
        </a>
      ) : null}
      {!inFlight.txHash ? (
        <p className="mt-3 max-w-[280px] text-[12px] text-muted-foreground">
          The swap may not have been submitted before the sheet closed. Check your wallet balance before trying again.
        </p>
      ) : null}
      {effective !== "pending" || !inFlight.txHash ? (
        <button
          type="button"
          onClick={onReset}
          className="mt-5 h-11 min-w-[160px] cursor-pointer rounded-full bg-theme-btn px-6 text-[14px] font-bold text-white shadow-sm transition-all hover:opacity-90 active:scale-[0.98]"
        >
          {effective === "confirmed" ? "Done" : "Dismiss"}
        </button>
      ) : (
        <button type="button" onClick={onReset} className="mt-5 cursor-pointer text-[12px] font-medium text-muted-foreground hover:text-foreground transition-colors">
          Dismiss
        </button>
      )}
    </div>
  );
}
