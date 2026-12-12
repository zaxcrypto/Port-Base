"use client";

import { useRef, useState } from "react";
import Image from "next/image";
import { motion, AnimatePresence } from "motion/react";
import {
  ChevronDown,
  Check,
  Copy,
  RotateCw,
  RotateCcw,
  Clock,
  ArrowUpRight,
} from "lucide-react";
import { explorerTxUrl, type CctpChainId } from "@/lib/cctp-chains";
import { truncateTxHash } from "@/lib/tx-verification";
import { Skeleton } from "@/components/ui/skeleton";
import { CompactPagination } from "@/components/ui/compact-pagination";
import { useGateway } from "../gateway-context";
import { cn } from "@/lib/utils";

const PAGE_SIZE = 10;

function getChainDetails(chainName?: string): { name: string; icon: string } {
  if (!chainName) return { name: "Arc Network", icon: "/brand/arc-network.svg" };
  const lower = chainName.toLowerCase();
  if (lower.includes("arc")) return { name: "Arc Network", icon: "/brand/arc-network.svg" };
  if (lower.includes("base")) return { name: "Base", icon: "/brand/base.svg" };
  if (lower.includes("arbitrum")) return { name: "Arbitrum One", icon: "/brand/arbitrum.svg" };
  if (lower.includes("avalanche") || lower.includes("avax")) return { name: "Avalanche", icon: "/brand/avalanche.svg" };
  if (lower.includes("optimism") || lower.includes("op ")) return { name: "Optimism", icon: "/brand/optimism.svg" };
  if (lower.includes("polygon")) return { name: "Polygon", icon: "/brand/polygon.svg" };
  if (lower.includes("solana") || lower.includes("sol")) return { name: "Solana", icon: "/brand/solana.svg" };
  if (lower.includes("eth")) return { name: "Ethereum", icon: "/brand/ethereum.svg" };
  return { name: chainName, icon: "/brand/arc-network.svg" };
}

export function GatewayHistoryList() {
  const { history, isInitialLoading, isRefreshing, refreshGateway } = useGateway();
  const [currentPage, setCurrentPage] = useState(1);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const topRef = useRef<HTMLDivElement>(null);

  const totalPages = Math.max(1, Math.ceil(history.length / PAGE_SIZE));
  const validPage = Math.min(currentPage, totalPages);
  const startIndex = (validPage - 1) * PAGE_SIZE;
  const paginatedHistory = history.slice(startIndex, startIndex + PAGE_SIZE);

  const handleCopy = (id: string, text: string) => {
    navigator.clipboard?.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  if (isInitialLoading && history.length === 0) {
    return (
      <div className="rounded-[28px] bg-card border border-border/80 shadow-xs p-4 sm:p-5 space-y-3 overflow-hidden select-none">
        <div className="flex items-center justify-between pb-2 border-b border-border/50">
          <Skeleton className="h-4.5 w-36 rounded-full" />
          <Skeleton className="h-6 w-16 rounded-full" />
        </div>
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="flex items-center justify-between gap-3 py-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <Skeleton className="size-6 rounded-full shrink-0" />
              <Skeleton className="h-3.5 w-40 rounded-full" />
            </div>
            <Skeleton className="h-3.5 w-20 rounded-full shrink-0" />
          </div>
        ))}
      </div>
    );
  }

  if (history.length === 0) {
    return (
      <div className="rounded-[28px] bg-card border border-border/80 p-8 text-center space-y-3 select-none">
        <Clock className="size-8 text-muted-foreground/60 mx-auto stroke-[1.8]" />
        <div className="text-[15px] font-bold text-foreground">
          No Gateway Activity Yet
        </div>
        <p className="fazer-meta max-w-xs mx-auto">
          Deposits and claims processed through Circle Gateway will appear here with live attestation tracking.
        </p>
        <button
          type="button"
          onClick={() => {
            void refreshGateway();
            setCurrentPage(1);
            setExpandedId(null);
          }}
          disabled={isRefreshing}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-muted hover:bg-muted/80 text-foreground transition-colors cursor-pointer disabled:opacity-50"
        >
          <RotateCcw className={cn("size-3", isRefreshing && "animate-spin")} />
          <span>Refresh</span>
        </button>
      </div>
    );
  }

  return (
    <div className="rounded-[28px] bg-card border border-border/80 shadow-xs p-4 sm:p-5 space-y-3 overflow-hidden select-none">
      <div ref={topRef} aria-hidden="true" className="scroll-mt-4" />
      <div className="flex items-center justify-between pb-2 border-b border-border/50">
        <div className="flex items-center gap-2">
          <span className="text-[15px] font-bold text-foreground">
            Gateway Activity
          </span>
          <span className="fazer-meta font-medium">
            ({history.length} transactions)
          </span>
        </div>
        <button
          type="button"
          onClick={() => {
            void refreshGateway();
            setCurrentPage(1);
            setExpandedId(null);
          }}
          disabled={isRefreshing}
          className="text-[11.5px] font-semibold text-muted-foreground hover:text-foreground inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-border/60 hover:border-border hover:bg-muted/50 transition-colors cursor-pointer disabled:opacity-50"
          title="Refresh live Gateway activity"
        >
          <RotateCcw className={cn("size-3", isRefreshing && "animate-spin")} />
          <span>Refresh</span>
        </button>
      </div>

      <div className="space-y-2">
        {paginatedHistory.map((item) => {
          const isDeposit = item.type === "deposit";
          const isExpanded = expandedId === item.id;
          const chain = getChainDetails(isDeposit ? item.sourceChain : item.destChain);

          const dateFull = new Date(item.timestamp).toLocaleString("en-US", {
            month: "short",
            day: "numeric",
            year: "numeric",
            hour: "numeric",
            minute: "2-digit",
            hour12: true,
          });

          return (
            <div
              key={item.id}
              className={cn(
                "rounded-[22px] transition-all duration-200 overflow-hidden border",
                isExpanded
                  ? "bg-slate-50/80 dark:bg-secondary/60 border-border/90 shadow-xs"
                  : "bg-muted/30 hover:bg-muted/50 border-border/60 hover:border-border/80"
              )}
            >
              {/* Ultra-clean 1-line collapsed row */}
              <button
                type="button"
                onClick={() => setExpandedId(isExpanded ? null : item.id)}
                aria-expanded={isExpanded}
                className="flex w-full items-center justify-between gap-3 px-3.5 py-3 text-left cursor-pointer select-none transition-colors"
              >
                <div className="flex items-center gap-3 min-w-0">
                  {/* Chain Logo */}
                  <div className="size-9 rounded-full border border-border/70 bg-background/90 flex items-center justify-center shrink-0 shadow-2xs overflow-hidden">
                    <Image
                      src={chain.icon}
                      alt={chain.name}
                      width={22}
                      height={22}
                      className="size-5.5 rounded-full object-contain"
                    />
                  </div>

                  <span className="text-[14px] sm:text-[14.5px] font-semibold text-foreground tracking-tight truncate">
                    {isDeposit ? `Deposit from ${chain.name}` : `Claim to ${chain.name}`}
                  </span>
                </div>

                <div className="flex items-center gap-2.5 shrink-0">
                  <span
                    className={cn(
                      "text-[14px] sm:text-[14.5px] font-bold tracking-tight whitespace-nowrap",
                      isDeposit
                        ? "text-success"
                        : "text-foreground"
                    )}
                  >
                    {isDeposit ? "+" : "-"}
                    {item.amount.toFixed(2)} USDC
                  </span>

                  <ChevronDown
                    className={cn(
                      "size-4 text-muted-foreground/60 transition-transform duration-200 shrink-0",
                      isExpanded && "rotate-180 text-foreground"
                    )}
                  />
                </div>
              </button>

              {/* Smooth slide expand details accordion */}
              <AnimatePresence initial={false}>
                {isExpanded ? (
                  <motion.div
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: "auto", opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ duration: 0.22, ease: "easeOut" }}
                    className="overflow-hidden"
                  >
                    <div className="border-t fazer-hairline px-4 pt-3 pb-3.5 space-y-2.5 text-[12.5px] sm:text-[13px] bg-slate-50/50 dark:bg-white/[0.02]">
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-muted-foreground">Status</span>
                        <span className="font-semibold text-foreground flex items-center gap-1">
                          {item.status === "available" || item.status === "completed" ? (
                            <span className="text-success inline-flex items-center gap-1">
                              <Check className="size-3.5 stroke-[2.5]" /> Available
                            </span>
                          ) : item.status === "indexing" ? (
                            <span className="text-sky-600 dark:text-sky-400 inline-flex items-center gap-1.5 font-bold">
                              <RotateCw className="size-3.5 animate-spin stroke-[2.2]" /> Indexing Deposit...
                            </span>
                          ) : (
                            <span className="text-muted-foreground">Processing</span>
                          )}
                        </span>
                      </div>

                      <div className="flex items-center justify-between gap-3">
                        <span className="text-muted-foreground">Network</span>
                        <div className="flex items-center gap-1.5 font-medium text-foreground">
                          <Image
                            src={chain.icon}
                            alt={chain.name}
                            width={16}
                            height={16}
                            className="size-4 rounded-full"
                          />
                          <span>{chain.name}</span>
                        </div>
                      </div>

                      {item.executionMode ? (
                        <div className="flex items-center justify-between gap-3">
                          <span className="text-muted-foreground">Execution Mode</span>
                          <span className="font-medium text-foreground">
                            {item.executionMode}
                          </span>
                        </div>
                      ) : null}

                      <div className="flex items-center justify-between gap-3">
                        <span className="text-muted-foreground">Date and Time</span>
                        <span className="font-medium text-foreground fazer-num">
                          {dateFull}
                        </span>
                      </div>

                      {item.recipientAddress ? (
                        <div className="flex items-center justify-between gap-3">
                          <span className="text-muted-foreground">Recipient</span>
                          <div className="flex items-center gap-1.5 font-sans fazer-num text-foreground font-medium">
                            <span>
                              {item.recipientAddress.slice(0, 8)}...{item.recipientAddress.slice(-6)}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleCopy(`rec-${item.id}`, item.recipientAddress!)}
                              className="hover:text-foreground/80 transition-colors p-0.5 rounded cursor-pointer"
                              title="Copy recipient address"
                            >
                              {copiedId === `rec-${item.id}` ? (
                                <Check className="size-3 text-success" />
                              ) : (
                                <Copy className="size-3 text-muted-foreground" />
                              )}
                            </button>
                          </div>
                        </div>
                      ) : null}

                      {item.transferId ? (
                        <div className="flex items-center justify-between gap-3">
                          <span className="text-muted-foreground">Gateway Transfer ID</span>
                          <div className="flex items-center gap-1.5 font-sans fazer-num text-foreground font-medium">
                            <span>{item.transferId}</span>
                            <button
                              type="button"
                              onClick={() => handleCopy(`id-${item.id}`, item.transferId!)}
                              className="hover:text-foreground/80 transition-colors p-0.5 rounded cursor-pointer"
                              title="Copy transfer ID"
                            >
                              {copiedId === `id-${item.id}` ? (
                                <Check className="size-3 text-success" />
                              ) : (
                                <Copy className="size-3 text-muted-foreground" />
                              )}
                            </button>
                          </div>
                        </div>
                      ) : null}

                      <div className="flex items-center justify-between gap-3">
                        <span className="text-muted-foreground">Transaction Hash</span>
                        {truncateTxHash(item.txHash) ? (
                          <div className="flex items-center gap-1.5 font-sans fazer-num text-foreground font-medium">
                            <a
                              href={item.chainId ? explorerTxUrl(item.chainId as CctpChainId, item.txHash) : undefined}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-0.5 hover:underline underline-offset-2 decoration-muted-foreground/50"
                              title="View on block explorer"
                            >
                              <span>{truncateTxHash(item.txHash)}</span>
                              <ArrowUpRight className="size-3 text-muted-foreground" />
                            </a>
                            <button
                              type="button"
                              onClick={() => handleCopy(`hash-${item.id}`, item.txHash)}
                              className="hover:text-foreground/80 transition-colors p-0.5 rounded cursor-pointer"
                              title="Copy transaction hash"
                            >
                              {copiedId === `hash-${item.id}` ? (
                                <Check className="size-3 text-success" />
                              ) : (
                                <Copy className="size-3 text-muted-foreground" />
                              )}
                            </button>
                          </div>
                        ) : (
                          <span className="text-muted-foreground/80 italic">Awaiting on-chain hash...</span>
                        )}
                      </div>
                    </div>
                  </motion.div>
                ) : null}
              </AnimatePresence>
            </div>
          );
        })}
      </div>

      {/* Pagination Controls (shown when history has more than 10 transactions) */}
      <CompactPagination
        page={validPage}
        totalPages={totalPages}
        onChange={(p) => {
          setCurrentPage(p);
          setExpandedId(null);
          topRef.current?.scrollIntoView({ block: "start" });
        }}
        className="mt-3 pt-3 pb-1 border-t fazer-hairline"
      />
    </div>
  );
}
