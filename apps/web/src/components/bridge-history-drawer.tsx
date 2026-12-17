"use client";

import { Check, ChevronDown, Copy, ExternalLink, RotateCw, Search, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import Image from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";
import { DrawerPortal } from "@/components/drawer-shell";
import { toast } from "@/components/dynamic-island-toast";
import { CompactPagination } from "@/components/ui/compact-pagination";
import { Skeleton } from "@/components/ui/skeleton";
import {
  BRIDGE_HISTORY_REFRESH_EVENT,
  bridgeHistoryRefreshMode,
  type UserBridgeTransfer,
} from "@/lib/bridge-history";
import { CCTP_CHAIN_LIST, type CctpChainId } from "@/lib/cctp-chains";
import {
  networkModeHeaders,
  readNetworkMode,
  subscribeNetworkMode,
  useNetworkMode,
} from "@/lib/network-mode-client";
import { STACKED_CARD_CLASS, STACKED_CARD_OVERLAP } from "@/lib/stacked-card";
import { cn } from "@/lib/utils";

export type { UserBridgeTransfer } from "@/lib/bridge-history";

const CHAIN_BY_ID = Object.fromEntries(CCTP_CHAIN_LIST.map((c) => [c.id, c]));

function ChainUsdcBridgeVisual({
  sourceIcon,
  destIcon,
  sourceName,
  destName,
  isPending,
}: {
  sourceIcon: string;
  destIcon: string;
  sourceName: string;
  destName: string;
  isPending: boolean;
}) {
  return (
    <div className="relative flex items-center shrink-0 h-8 w-[64px] select-none">
      <Image
        src={sourceIcon}
        alt={sourceName}
        width={26}
        height={26}
        className="size-[26px] rounded-full object-contain shrink-0 z-10"
      />
      <motion.div
        animate={
          isPending
            ? { x: [-5, 5, -5], scale: [0.95, 1.06, 0.95] }
            : { x: 0, scale: 1 }
        }
        transition={
          isPending
            ? { duration: 1.8, repeat: Infinity, ease: "easeInOut" }
            : { duration: 0.2 }
        }
        className="absolute left-1/2 -translate-x-1/2 z-20 size-[20px] rounded-full ring-2 ring-card bg-card flex items-center justify-center overflow-hidden"
      >
        <Image
          src="/brand/usdc-token.svg"
          alt="USDC"
          width={20}
          height={20}
          className="size-full object-contain"
        />
      </motion.div>
      <Image
        src={destIcon}
        alt={destName}
        width={26}
        height={26}
        className="size-[26px] rounded-full object-contain shrink-0 ml-auto z-10"
      />
    </div>
  );
}

export function BridgeHistoryDrawer({
  isOpen,
  onClose,
}: {
  isOpen: boolean;
  onClose: () => void;
}) {
  const [transfers, setTransfers] = useState<UserBridgeTransfer[]>([]);
  const [page, setPage] = useState(1);
  const [pageDirection, setPageDirection] = useState<1 | -1>(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [hasLoaded, setHasLoaded] = useState(false);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [mintingHash, setMintingHash] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [chainMenuOpen, setChainMenuOpen] = useState(false);
  const [lookupChain, setLookupChain] = useState<CctpChainId | null>(null);
  const [lookupHash, setLookupHash] = useState("");
  const [checkingHash, setCheckingHash] = useState(false);
  const [lookupMinting, setLookupMinting] = useState(false);
  const [lookupResult, setLookupResult] = useState<{
    burnTxHash: string;
    sourceChain: CctpChainId;
    destChain: CctpChainId | null;
    amountUsdc: string | null;
    recipient: string | null;
    irisStatus: string;
    delayReason: string | null;
    dbStatus: string | null;
    mintTxHash: string | null;
    mintExplorerUrl: string | null;
    canMint: boolean;
  } | null>(null);
  const [networkMode] = useNetworkMode();

  const requestHistory = useCallback(async (targetPage: number) => {
    const res = await fetch(`/api/bridge/history?page=${targetPage}&limit=10`, {
      cache: "no-store",
      credentials: "include",
      headers: networkModeHeaders(undefined, networkMode),
    });
    if (!res.ok) return null;
    return (await res.json()) as {
      transfers?: UserBridgeTransfer[];
      hasMore?: boolean;
    };
  }, [networkMode]);

  const fetchHistory = useCallback(
    async (targetPage: number = page, options: { background?: boolean } = {}) => {
      if (!options.background) setLoading(true);
      try {
        const json = await requestHistory(targetPage);
        if (!json) return;
        setTransfers(json.transfers ?? []);
        setHasMore(Boolean(json.hasMore));
      } finally {
        if (!options.background) setLoading(false);
        setHasLoaded(true);
      }
    },
    [page, requestHistory],
  );

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    void (async () => {
      setLoading(true);
      try {
        const json = await requestHistory(page);
        if (!json || cancelled) return;
        const items = json.transfers ?? [];
        if (items.length === 0 && page > 1) {
          setPageDirection(-1);
          setPage((p) => Math.max(1, p - 1));
          return;
        }
        setTransfers(items);
        setHasMore(Boolean(json.hasMore));
      } finally {
        if (!cancelled) {
          setLoading(false);
          setHasLoaded(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isOpen, page, requestHistory]);

  const previousNetworkModeRef = useRef(networkMode);
  useEffect(() => {
    return subscribeNetworkMode(() => {
      const nextMode = readNetworkMode();
      if (previousNetworkModeRef.current === nextMode) return;
      previousNetworkModeRef.current = nextMode;
      setTransfers([]);
      setHasLoaded(false);
      setExpandedId(null);
      if (page !== 1) {
        setPageDirection(-1);
        setPage(1);
      }
    });
  }, [page]);

  useEffect(() => {
    const onHistoryRefresh = (event: Event) => {
      const refreshMode = bridgeHistoryRefreshMode(event);
      if (refreshMode && refreshMode !== networkMode) return;
      setExpandedId(null);
      if (!isOpen) {
        setTransfers([]);
        setHasLoaded(false);
        if (page !== 1) {
          setPageDirection(-1);
          setPage(1);
        }
        return;
      }
      if (page !== 1) {
        setPageDirection(-1);
        setPage(1);
        return;
      }
      void fetchHistory(1, { background: true });
    };
    window.addEventListener(BRIDGE_HISTORY_REFRESH_EVENT, onHistoryRefresh);
    return () => window.removeEventListener(BRIDGE_HISTORY_REFRESH_EVENT, onHistoryRefresh);
  }, [fetchHistory, isOpen, networkMode, page]);

  const hasPendingTransfer = transfers.some((t) => {
    const status = t.displayStatus;
    return status !== "completed" && status !== "failed";
  });

  useEffect(() => {
    if (!isOpen || !hasPendingTransfer) return;
    const timer = setInterval(() => {
      void (async () => {
        try {
          const json = await requestHistory(page);
          if (!json) return;
          setTransfers(json.transfers ?? []);
          setHasMore(Boolean(json.hasMore));
        } catch {
          // silent background poll
        }
      })();
    }, 4000);
    return () => clearInterval(timer);
  }, [isOpen, page, hasPendingTransfer, requestHistory]);

  function copyValue(value: string, key: string, label: string) {
    void navigator.clipboard?.writeText(value);
    setCopiedKey(key);
    toast.success(`${label} copied`);
    setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev));
    }, 1500);
  }

  async function handleCompleteMint(burnTxHash: string) {
    setMintingHash(burnTxHash);
    try {
      const res = await fetch("/api/bridge/history/mint", {
        method: "POST",
        credentials: "include",
        headers: networkModeHeaders({ "Content-Type": "application/json" }, networkMode),
        body: JSON.stringify({ burnTxHash }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json?.error?.message ?? "Mint failed");
        await fetchHistory();
        return;
      }
      if (json.status === "pending") {
        toast.info(json.message ?? "Attestation still in progress");
        return;
      }
      toast.success("USDC minted successfully");
      await fetchHistory();
    } finally {
      setMintingHash(null);
    }
  }

  async function handleCheckHash() {
    if (!lookupChain) {
      toast.error("Please select a source chain");
      setChainMenuOpen(true);
      return;
    }
    const trimmed = lookupHash.trim();
    if (trimmed.length < 10) {
      toast.error("Enter a valid burn transaction hash");
      return;
    }
    setCheckingHash(true);
    try {
      const params = new URLSearchParams({
        sourceChain: lookupChain,
        burnTxHash: trimmed,
      });
      const res = await fetch(`/api/bridge/history/check?${params.toString()}`, {
        cache: "no-store",
        credentials: "include",
        headers: networkModeHeaders(undefined, networkMode),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json?.error?.message ?? "Failed to check burn hash");
        return;
      }
      setLookupResult(json);
    } finally {
      setCheckingHash(false);
    }
  }

  async function handleLookupMint() {
    if (!lookupResult) return;
    setLookupMinting(true);
    try {
      const res = await fetch("/api/bridge/history/mint", {
        method: "POST",
        credentials: "include",
        headers: networkModeHeaders({ "Content-Type": "application/json" }, networkMode),
        body: JSON.stringify({
          burnTxHash: lookupResult.burnTxHash,
          sourceChain: lookupResult.sourceChain,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json?.error?.message ?? "Mint failed");
        return;
      }
      if (json.status === "pending") {
        toast.info(json.message ?? "Attestation still in progress");
        return;
      }
      toast.success("USDC minted successfully");
      setLookupResult((prev) =>
        prev
          ? {
              ...prev,
              dbStatus: "minted",
              mintTxHash: json.mintTxHash ?? prev.mintTxHash,
              mintExplorerUrl: json.explorerUrl ?? prev.mintExplorerUrl,
              canMint: false,
            }
          : null,
      );
      await fetchHistory();
    } finally {
      setLookupMinting(false);
    }
  }

  return (
    <DrawerPortal isOpen={isOpen} onClose={onClose}>
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label="Bridge History"
        layout
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{
          duration: 0.34,
          ease: [0.16, 1, 0.3, 1],
          layout: { duration: 0.28, ease: [0.16, 1, 0.3, 1] },
        }}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg max-h-[85dvh] rounded-t-[36px] bg-card border-t border-x border-border shadow-xl flex flex-col overflow-hidden"
      >
        <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />

        <div className="flex items-center justify-between px-6 pt-3 pb-3 border-b border-border/60 shrink-0">
          <h2 className="text-[18px] font-semibold tracking-tight text-foreground">
            Bridge History
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close bridge history"
            className="size-8 rounded-full bg-muted/70 hover:bg-muted flex items-center justify-center text-foreground transition-colors cursor-pointer"
          >
            <X className="size-4" />
          </button>
        </div>

        <div
          ref={scrollContainerRef}
          onScroll={() => {
            if (chainMenuOpen) setChainMenuOpen(false);
          }}
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain touch-pan-y no-scrollbar p-4 sm:p-5 pb-8 space-y-3"
        >
          {/* Manual Burn Hash Status Checker & Mint Recovery */}
          <div className="surface rounded-[20px] px-4 py-3.5 space-y-2.5">
            <div className="flex items-center gap-2 text-[13.5px] font-semibold text-foreground">
              <Search className="size-4 text-muted-foreground" aria-hidden="true" />
              <span>Check / Mint by Burn Hash</span>
            </div>

            <div className="px-0.5 space-y-2.5">
                    <div className="grid grid-cols-1 sm:grid-cols-[auto_1fr_auto] gap-2 items-center">
                      <div className="relative">
                        <button
                          type="button"
                          onClick={() => setChainMenuOpen((prev) => !prev)}
                          aria-expanded={chainMenuOpen}
                          aria-label="Select source chain"
                          className="h-9 w-full sm:w-auto px-3 rounded-full border border-border/80 bg-card hover:bg-muted/50 flex items-center justify-between gap-2 text-[13px] font-semibold text-foreground transition-colors cursor-pointer shrink-0"
                        >
                          <span className="flex items-center gap-2">
                            {lookupChain ? (
                              <>
                                <Image
                                  src={CHAIN_BY_ID[lookupChain]?.icon ?? "/brand/base.svg"}
                                  alt={CHAIN_BY_ID[lookupChain]?.shortName ?? lookupChain}
                                  width={18}
                                  height={18}
                                  className="size-4.5 rounded-full object-contain shrink-0"
                                />
                                <span>{CHAIN_BY_ID[lookupChain]?.shortName ?? lookupChain}</span>
                              </>
                            ) : (
                              <span className="text-muted-foreground font-medium">Select chain</span>
                            )}
                          </span>
                          <ChevronDown
                            className={`size-3.5 text-muted-foreground transition-transform duration-150 ${
                              chainMenuOpen ? "rotate-180" : ""
                            }`}
                          />
                        </button>

                        {chainMenuOpen ? (
                          <>
                            <div
                              className="fixed inset-0 z-30"
                              onClick={() => setChainMenuOpen(false)}
                            />
                            <div
                              onWheel={(e) => e.stopPropagation()}
                              onTouchMove={(e) => e.stopPropagation()}
                              className="absolute left-0 top-full mt-2 z-40 w-52 max-h-72 overflow-y-auto overscroll-contain thin-scrollbar rounded-[24px] bg-card border border-border shadow-[0_12px_32px_rgba(0,0,0,0.12)] dark:shadow-[0_16px_36px_rgba(0,0,0,0.6)] p-1.5 flex flex-col gap-0.5 select-none"
                            >
                              {CCTP_CHAIN_LIST.map((c) => {
                                const isSelected = c.id === lookupChain;
                                return (
                                  <button
                                    key={c.id}
                                    type="button"
                                    onClick={() => {
                                      setLookupChain(c.id);
                                      setLookupResult(null);
                                      setChainMenuOpen(false);
                                    }}
                                    className={`w-full px-3 py-2 rounded-[16px] flex items-center justify-between gap-2 text-[13px] font-semibold transition-colors cursor-pointer ${
                                      isSelected
                                        ? "bg-muted text-foreground"
                                        : "text-foreground hover:bg-muted/70"
                                    }`}
                                  >
                                    <span className="flex items-center gap-2.5 min-w-0">
                                      <Image
                                        src={c.icon}
                                        alt={c.shortName}
                                        width={20}
                                        height={20}
                                        className="size-5 rounded-full object-contain shrink-0"
                                      />
                                      <span className="truncate">{c.shortName}</span>
                                    </span>
                                    {isSelected ? (
                                      <Check className="size-3.5 text-foreground shrink-0" />
                                    ) : null}
                                  </button>
                                );
                              })}
                            </div>
                          </>
                        ) : null}
                      </div>
                      <input
                        type="text"
                        placeholder="Paste burn tx hash (0x... or Solana sig)"
                        value={lookupHash}
                        onChange={(e) => {
                          setLookupHash(e.target.value);
                          setLookupResult(null);
                        }}
                        className="h-9 w-full rounded-full border border-input bg-card px-3.5 text-[12.5px] font-sans text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                      />
                      <button
                        type="button"
                        disabled={checkingHash}
                        onClick={() => void handleCheckHash()}
                        className="h-9 px-4 rounded-full bg-theme-btn text-white text-[12.5px] font-semibold cursor-pointer active:scale-95 transition-all disabled:opacity-60"
                      >
                        {checkingHash ? "Checking..." : "Check"}
                      </button>
                    </div>

                    {lookupResult ? (
                      <div className="rounded-2xl border border-border bg-background/60 dark:bg-white/[0.03] fazer-divide overflow-hidden text-[12.5px]">
                        {lookupResult.amountUsdc ? (
                          <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                            <span className="text-muted-foreground">Amount</span>
                            <div className="flex items-center gap-1.5 font-semibold text-foreground">
                              <Image
                                src="/brand/usdc-token.svg"
                                alt="USDC"
                                width={16}
                                height={16}
                                className="size-4 rounded-full shrink-0"
                              />
                              <span>{lookupResult.amountUsdc} USDC</span>
                            </div>
                          </div>
                        ) : null}

                        {lookupResult.recipient ? (
                          <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                            <span className="text-muted-foreground shrink-0">Destination Address</span>
                            <button
                              type="button"
                              onClick={() =>
                                copyValue(lookupResult.recipient!, "lookup-recipient", "Address")
                              }
                              className="inline-flex items-center gap-1.5 font-sans fazer-num text-[12px] font-semibold text-foreground hover:opacity-75 transition-opacity cursor-pointer"
                            >
                              <span>
                                {lookupResult.recipient.slice(0, 8)}...{lookupResult.recipient.slice(-6)}
                              </span>
                              {copiedKey === "lookup-recipient" ? (
                                <Check className="size-3.5 text-success" />
                              ) : (
                                <Copy className="size-3.5 text-muted-foreground" />
                              )}
                            </button>
                          </div>
                        ) : null}

                        {lookupResult.destChain ? (
                          <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                            <span className="text-muted-foreground">Destination Chain</span>
                            <div className="flex items-center gap-1.5 font-semibold text-foreground">
                              {CHAIN_BY_ID[lookupResult.destChain]?.icon ? (
                                <Image
                                  src={CHAIN_BY_ID[lookupResult.destChain]!.icon}
                                  alt={CHAIN_BY_ID[lookupResult.destChain]!.shortName}
                                  width={16}
                                  height={16}
                                  className="size-4 rounded-full shrink-0"
                                />
                              ) : null}
                              <span>
                                {CHAIN_BY_ID[lookupResult.destChain]?.shortName ?? lookupResult.destChain}
                              </span>
                            </div>
                          </div>
                        ) : null}

                        <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                          <span className="text-muted-foreground">Iris Attestation Status</span>
                          <span
                            className={`font-semibold ${
                              lookupResult.irisStatus === "complete"
                                ? "text-success"
                                : lookupResult.irisStatus === "not_found"
                                  ? "text-destructive"
                                  : "text-[#0284c7] dark:text-[#38bdf8]"
                            }`}
                          >
                            {lookupResult.irisStatus === "complete"
                              ? "Ready"
                              : lookupResult.irisStatus === "not_found"
                                ? "Not Found"
                                : "Pending"}
                          </span>
                        </div>

                        {lookupResult.mintTxHash ? (
                          <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                            <span className="text-muted-foreground shrink-0">Mint Tx</span>
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className="font-sans fazer-num text-[12px] text-foreground truncate">
                                {lookupResult.mintTxHash}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  copyValue(lookupResult.mintTxHash!, "lookup-mint", "Mint Tx")
                                }
                                className="size-6 rounded-md hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground shrink-0 cursor-pointer"
                                aria-label="Copy mint hash"
                              >
                                {copiedKey === "lookup-mint" ? (
                                  <Check className="size-3.5 text-success" />
                                ) : (
                                  <Copy className="size-3.5" />
                                )}
                              </button>
                              {lookupResult.mintExplorerUrl ? (
                                <a
                                  href={lookupResult.mintExplorerUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="size-6 rounded-md hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground shrink-0"
                                  aria-label="Open mint transaction in explorer"
                                >
                                  <ExternalLink className="size-3.5" />
                                </a>
                              ) : null}
                            </div>
                          </div>
                        ) : null}

                        {lookupResult.canMint ? (
                          <div className="p-3">
                            <button
                              type="button"
                              disabled={lookupMinting}
                              onClick={() => void handleLookupMint()}
                              className="w-full h-9 rounded-full bg-theme-btn text-white text-[13px] font-semibold cursor-pointer active:scale-95 transition-all disabled:opacity-60"
                            >
                              {lookupMinting ? "Minting USDC..." : "Mint USDC Now"}
                            </button>
                          </div>
                        ) : null}
                      </div>
                    ) : null}
            </div>
          </div>

          {!hasLoaded || loading ? (
            <ul className="flex flex-col">
              {Array.from({ length: 4 }).map((_, idx) => (
                <li key={idx} className={cn("px-4 py-3.5 sm:px-5 flex items-center justify-between gap-3", STACKED_CARD_CLASS, idx > 0 && STACKED_CARD_OVERLAP)}>
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="flex items-center -space-x-2 shrink-0">
                      <Skeleton className="size-[26px] rounded-full bg-muted" />
                      <Skeleton className="size-[24px] rounded-full bg-muted" />
                      <Skeleton className="size-[26px] rounded-full bg-muted" />
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <Skeleton className="h-4 w-24 rounded-full bg-muted" />
                      <Skeleton className="h-3 w-28 rounded-full bg-muted" />
                    </div>
                  </div>
                  <Skeleton className="h-4 w-20 rounded-full bg-muted shrink-0" />
                </li>
              ))}
            </ul>
          ) : transfers.length === 0 ? (
            <div className="py-10 flex flex-col items-center gap-3 text-center">
              <ChainUsdcBridgeVisual
                sourceIcon="/brand/arc-network.svg"
                destIcon="/brand/solana.svg"
                sourceName="Arc"
                destName="Solana"
                isPending={false}
              />
              <p className="text-[14px] font-medium text-muted-foreground">
                No bridge transfers yet
              </p>
            </div>
          ) : (
            <AnimatePresence mode="wait" initial={false}>
              <motion.ul
                key={`history-page-${page}`}
                initial={{ opacity: 0, x: pageDirection * 24 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: pageDirection * -24 }}
                transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
                className="flex flex-col"
              >
                {transfers.map((tx, idx) => {
                const src = CHAIN_BY_ID[tx.sourceChain];
                const dst = CHAIN_BY_ID[tx.destChain];
                const isExpanded = expandedId === tx.id;
                const displayStatus = tx.displayStatus;
                const isPending = displayStatus !== "completed" && displayStatus !== "failed";
                const statusLabel =
                  displayStatus === "completed"
                    ? "Completed"
                    : displayStatus === "failed"
                      ? "Action Needed"
                      : displayStatus === "burning"
                        ? "Burning"
                        : displayStatus === "minting"
                          ? "Minting"
                          : "Attesting";

                return (
                  <li key={tx.id} className={cn("px-4 py-3.5 sm:px-5 transition-colors", STACKED_CARD_CLASS, idx > 0 && STACKED_CARD_OVERLAP)}>
                    <button
                      type="button"
                      onClick={() => setExpandedId(isExpanded ? null : tx.id)}
                      aria-expanded={isExpanded}
                      className="w-full flex items-center justify-between gap-3 text-left cursor-pointer select-none"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <ChainUsdcBridgeVisual
                          sourceIcon={src?.icon ?? "/brand/arc-network.svg"}
                          destIcon={dst?.icon ?? "/brand/ethereum.svg"}
                          sourceName={src?.shortName ?? tx.sourceChain}
                          destName={dst?.shortName ?? tx.destChain}
                          isPending={isPending}
                        />
                        <div className="min-w-0">
                          <p className="text-[14px] font-bold tracking-tight text-foreground truncate">
                            {tx.amountUsdc} USDC
                          </p>
                          <p className="text-[12px] text-muted-foreground truncate">
                            {src?.shortName ?? tx.sourceChain} → {dst?.shortName ?? tx.destChain}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {isPending ? (
                          <RotateCw
                            className="size-3.5 animate-spin text-[#0284c7] dark:text-[#38bdf8] shrink-0"
                            aria-hidden="true"
                          />
                        ) : null}
                        <span
                          className={`text-[12px] font-semibold whitespace-nowrap ${displayStatus === "completed"
                            ? "text-success"
                            : displayStatus === "failed"
                              ? "text-destructive"
                              : "text-[#0284c7] dark:text-[#38bdf8]"
                            }`}
                        >
                          {statusLabel}
                        </span>
                        <ChevronDown
                          className={`size-4 text-muted-foreground transition-transform duration-200 ${isExpanded ? "rotate-180" : ""
                            }`}
                          aria-hidden="true"
                        />
                      </div>
                    </button>

                    <AnimatePresence initial={false}>
                      {isExpanded ? (
                        <motion.div
                          initial={{ height: 0, opacity: 0 }}
                          animate={{ height: "auto", opacity: 1 }}
                          exit={{ height: 0, opacity: 0 }}
                          transition={{ duration: 0.2 }}
                          className="overflow-hidden"
                        >
                          <div className="pt-3 text-[12.5px]">
                            <div className="rounded-2xl border border-border bg-background/60 dark:bg-white/[0.03] fazer-divide overflow-hidden">
                              {[
                                {
                                  key: `burn:${tx.id}`,
                                  label: "Burn Tx",
                                  value: tx.burnTxHash.startsWith("pending:")
                                    ? "Signing / Burning..."
                                    : tx.burnTxHash,
                                  canCopy: !tx.burnTxHash.startsWith("pending:"),
                                  href: tx.burnExplorerUrl,
                                },
                                ...(tx.mintTxHash
                                  ? [{
                                      key: `mint:${tx.id}`,
                                      label: "Mint Tx",
                                      value: tx.mintTxHash,
                                      canCopy: true,
                                      href: tx.mintExplorerUrl,
                                    }]
                                  : []),
                                {
                                  key: `rcpt:${tx.id}`,
                                  label: "Recipient",
                                  value: tx.recipient,
                                  canCopy: true,
                                  href: null,
                                },
                                {
                                  key: `network-fee:${tx.id}`,
                                  label: "Network Fee",
                                  value: tx.networkFeeUsdc === "0" ? (networkMode === "testnet" ? "Free · Sponsored" : "0.00 USDC") : `${tx.networkFeeUsdc} USDC`,
                                  canCopy: false,
                                  href: null,
                                },
                                {
                                  key: `fazer-fee:${tx.id}`,
                                  label: "Fazer Fee",
                                  value: tx.fazerFeeUsdc === "0" ? (networkMode === "testnet" ? "Free · Sponsored" : "0.00 USDC") : `${tx.fazerFeeUsdc} USDC`,
                                  canCopy: false,
                                  href: null,
                                },
                              ].map((item) => (
                                <div
                                  key={item.key}
                                  className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                                >
                                  <span className="text-muted-foreground shrink-0">{item.label}</span>
                                  <div className="flex items-center gap-2 min-w-0">
                                    <span className="font-sans fazer-num text-[12px] text-foreground truncate">
                                      {item.value.length > 18 && item.canCopy
                                        ? `${item.value.slice(0, 8)}...${item.value.slice(-6)}`
                                        : item.value}
                                    </span>
                                    {item.canCopy ? (
                                      <button
                                        type="button"
                                        onClick={() => copyValue(item.value, item.key, item.label)}
                                        aria-label={`Copy ${item.label}`}
                                        className="size-7 rounded-full border border-border bg-card hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
                                      >
                                        {copiedKey === item.key ? (
                                          <Check className="size-3.5 text-success" />
                                        ) : (
                                          <Copy className="size-3.5" />
                                        )}
                                      </button>
                                    ) : null}
                                    {item.href ? (
                                      <a
                                        href={item.href}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        aria-label={`Open ${item.label} in explorer`}
                                        className="size-7 rounded-full border border-border bg-card hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors shrink-0"
                                      >
                                        <ExternalLink className="size-3.5" />
                                      </a>
                                    ) : null}
                                  </div>
                                </div>
                              ))}
                              <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                                <span className="text-muted-foreground">Time</span>
                                <span className="text-foreground">
                                  {new Date(tx.createdAt).toLocaleString()}
                                </span>
                              </div>
                              {tx.errorMessage ? (
                                <div className="max-h-24 overflow-y-auto thin-scrollbar px-3.5 py-2.5 text-[12px] leading-relaxed text-destructive break-all">
                                  {tx.errorMessage}
                                </div>
                              ) : null}
                            </div>
                            {tx.status === "burned" && tx.forwarded ? (
                              <div className="px-3.5 py-2.5 text-[12px] text-muted-foreground">
                                Circle is completing your transfer
                              </div>
                            ) : null}
                            {tx.status !== "minted" && !tx.burnTxHash.startsWith("pending:") ? (
                              <div className="pt-2.5">
                                <button
                                  type="button"
                                  disabled={mintingHash === tx.burnTxHash}
                                  onClick={() => void handleCompleteMint(tx.burnTxHash)}
                                  className="w-full h-9 px-5 rounded-full bg-theme-btn text-white text-[13px] font-semibold cursor-pointer active:scale-95 transition-all"
                                >
                                  {mintingHash === tx.burnTxHash
                                    ? "Completing Mint..."
                                    : "Claim / Complete Mint"}
                                </button>
                              </div>
                            ) : null}
                          </div>
                        </motion.div>
                      ) : null}
                    </AnimatePresence>
                  </li>
                );
              })}
              </motion.ul>
            </AnimatePresence>
          )}

          {hasLoaded && (page > 1 || hasMore) ? (
            <CompactPagination
              page={page}
              hasNext={hasMore && transfers.length >= 10}
              loading={loading}
              onChange={(next) => {
                setExpandedId(null);
                setPageDirection(next > page ? 1 : -1);
                setPage(next);
                scrollContainerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
              }}
              className="pt-2"
            />
          ) : null}
        </div>
      </motion.div>
    </DrawerPortal>
  );
}
