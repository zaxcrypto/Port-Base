"use client";

import { ArrowLeft, ArrowUpRight, ChevronDown, Lock, Maximize2, RotateCw, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { DrawerPortal } from "@/components/drawer-shell";
import { toast } from "@/components/dynamic-island-toast";
import { ClaimInbox, ClaimSkeleton } from "@/app/claim/claim-flow";
import { LoadFailed } from "@/app/claim/load-failed";
import { RefundsContent, RefundsSkeleton } from "@/app/refunds/refunds-view";
import { Button } from "@/components/ui/button";
import { showUsdc, sumUsdc } from "@/lib/amount";
import { apiRequest } from "@/lib/api/client";
import { claimResponse, linkedClaimableResponse } from "@/lib/api/contract";
import { useApi } from "@/lib/api/use-api";
import { parseUsdc } from "@/lib/chain";
import { useLockBodyScroll } from "@/lib/use-lock-body-scroll";
import { useIsMounted } from "@/lib/use-is-mounted";
import { Skeleton } from "@/components/ui/skeleton";
import { useExtensionSurface, withSurface } from "@/lib/extension-surface";
import { useNetworkMode } from "@/lib/network-mode-client";
import { AssetTokenIcon } from "@/components/asset-token-icon";
import { AssetLogoStack, formatClaimExpiry, formatClaimRelativeTime, groupClaimsByToken, LINKED_CLAIMS_CHANGED_EVENT } from "@/components/claim-assets";
import { clearFlowState, FLOW_KEYS, writeFlowState } from "@/lib/flow-persistence";
import { TOKENIZED_STOCKS_CHANGED_EVENT } from "@/lib/tokenized-stocks";
import { cn } from "@/lib/utils";

/**
 * Curved summary banner showing total USDC available to claim across all linked accounts,
 * with a one-tap "Claim All" action to the user's Fazer wallet and an Instant Claim link for external wallets.
 */
function TestnetClaimSummaryBanner({ onClaimed }: { onClaimed?: () => void }) {
  const surface = useExtensionSurface();
  const [claimMode] = useNetworkMode();
  const { remote, reload } = useApi("/api/claim/linked", linkedClaimableResponse);
  const [busy, setBusy] = useState(false);
  // Synchronous double-submit guard: state alone lets a fast second tap queue a repeat POST.
  const busyRef = useRef(false);
  const [sentPayments, setSentPayments] = useState<Record<string, string>>({});

  const [expandedClaimAll, setExpandedClaimAll] = useState(false);
  const [expandedProtectedInfo, setExpandedProtectedInfo] = useState(false);

  // First-load: skeleton pills, never a false "0.00 USDC" + dead Claim All. A failed first
  // load gets the error/retry affordance; failed reloads keep showing the last good data.
  if (remote.status === "loading") return <ClaimBannerSkeleton />;
  if (remote.status === "failed") return <LoadFailed what="your claimable payments" error={remote.error} onRetry={reload} />;

  const linkedAccounts = remote.data.accounts;

  // All waiting payments across accounts
  const allWaitingPayments = linkedAccounts.flatMap((a) =>
    a.payments
      .filter((p) => !(p.id in sentPayments))
      .map((p) => ({
        platform: a.platform,
        id: p.id,
        receive: p.receive,
        requiresPassword: p.requiresPassword,
      })),
  );

  // Normal payments (can be claimed all at once to Fazer wallet)
  const normalPayments = allWaitingPayments.filter((p) => !p.requiresPassword);
  const totalNormalReceive = normalPayments.length > 0 ? sumUsdc(normalPayments.map((p) => p.receive)) : "0";
  const hasNormalWaiting = parseUsdc(totalNormalReceive) > 0n;
  const displayNormalAmount = showUsdc(totalNormalReceive);

  // Password protected payments
  const protectedPayments = allWaitingPayments.filter((p) => p.requiresPassword);
  const totalProtectedReceive = protectedPayments.length > 0 ? sumUsdc(protectedPayments.map((p) => p.receive)) : "0";
  const displayProtectedAmount = showUsdc(totalProtectedReceive);

  async function handleClaimAll() {
    if (!hasNormalWaiting || normalPayments.length === 0 || busyRef.current) return;

    busyRef.current = true;
    setBusy(true);
    // One aggregated toast for the batch, updated in place when the calls settle.
    const toastId = "claim-all";
    toast.loading(`Claiming ${normalPayments.length} payments...`, { id: toastId });
    try {
      for (const p of normalPayments) {
        await apiRequest("/api/claim/linked", claimResponse, {
          method: "POST",
          body: JSON.stringify({
            platform: p.platform,
            paymentId: p.id,
          }),
        });
        setSentPayments((prev) => ({ ...prev, [p.id]: p.receive }));
      }
      toast.success("All standard payments claimed to your Fazer wallet!", { id: toastId });
      reload();
      onClaimed?.();
    } catch {
      toast.error("Couldn't claim payments. Try again in a moment.", { id: toastId });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2 sm:gap-2.5">
      {/* 1. Standard USDC Available to Claim: (Logo) 50.00 USDC [Claim All] */}
      <div className="rounded-[22px] bg-gradient-to-b from-card to-muted/30 border border-border/80 shadow-xs overflow-hidden">
        <div
          onClick={() => setExpandedClaimAll((prev) => !prev)}
          className="p-3 sm:p-3.5 flex items-center justify-between gap-3 cursor-pointer select-none hover:bg-muted/20 transition-colors"
        >
          <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
            <img
              src="/brand/usdc-token.svg"
              alt="USDC"
              width={26}
              height={26}
              className="rounded-full shrink-0 select-none shadow-sm"
              style={{ width: 26, height: 26 }}
            />
            <div className="flex items-baseline gap-1.5 min-w-0">
              <span className="text-[19px] sm:text-[22px] font-bold text-foreground tracking-tight fazer-num leading-none">
                {displayNormalAmount}
              </span>
              <span className="text-[11px] sm:text-xs font-semibold text-muted-foreground">USDC</span>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <div
              className={cn(
                "relative rounded-full px-3.5 sm:px-4 h-8 sm:h-9 text-[12px] sm:text-[13px] font-semibold shrink-0 transition-all active:scale-[0.97] flex items-center gap-1.5 cursor-pointer shadow-none! [box-shadow:none]!",
                hasNormalWaiting
                  ? "bg-theme-btn text-white"
                  : "bg-muted text-muted-foreground/60 cursor-not-allowed opacity-50 shadow-none",
              )}
            >
              <span className="relative z-10">{busy ? "Claiming…" : "Claim All"}</span>
              <ChevronDown
                className={cn(
                  "relative z-10 size-3.5 transition-transform",
                  expandedClaimAll && "rotate-180"
                )}
              />
            </div>
          </div>
        </div>

        {/* Expandable Claim All Action & External Wallet Option via Instant Claim */}
        <AnimatePresence>
          {expandedClaimAll && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.18, ease: "easeInOut" }}
              className="border-t fazer-hairline bg-muted/20 px-3.5 py-3 flex flex-col gap-2.5 text-[12.5px]"
            >
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="font-semibold text-foreground text-[12.5px]">
                    Claim directly to Fazer wallet
                  </p>
                  <p className="fazer-meta">
                    {claimMode === "mainnet" ? "On-chain settlement on Base" : "Gas-sponsored on-chain settlement on Arc Network"}
                  </p>
                </div>
                <Button
                  size="sm"
                  onClick={handleClaimAll}
                  disabled={busy || !hasNormalWaiting}
                  aria-busy={busy || undefined}
                  className={cn(
                    "px-4 h-8 rounded-full text-[12px] font-semibold transition-all active:scale-[0.98] select-none shrink-0 shadow-none",
                    hasNormalWaiting
                      ? "bg-theme-btn text-white hover:opacity-95 cursor-pointer opacity-100 shadow-none"
                      : "bg-muted text-muted-foreground/60 cursor-not-allowed opacity-50 shadow-none"
                  )}
                >
                  {busy ? <><RotateCw className="size-3.5 animate-spin" aria-hidden="true" /><span>{`Claiming ${displayNormalAmount} USDC...`}</span></> : `Claim ${displayNormalAmount} USDC`}
                </Button>
              </div>

              <div className="pt-2 border-t fazer-hairline flex items-center justify-between gap-2 text-[12px] text-muted-foreground">
                <span>Want to claim to an external wallet or another chain?</span>
                <Link
                  href={withSurface("/instantclaim", surface)}
                  onClick={() => onClaimed?.()}
                  className="inline-flex items-center gap-1 font-semibold text-foreground hover:underline shrink-0"
                >
                  <span>Instant Claim</span>
                  <ArrowUpRight className="size-3.5" />
                </Link>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* 2. Password-Protected USDC: (Logo) 100.00 USDC (Lock) [Dropdown v] */}
      <div className="rounded-[22px] bg-gradient-to-b from-card to-muted/20 border border-border/80 shadow-xs overflow-hidden">
        <div
          onClick={() => setExpandedProtectedInfo((prev) => !prev)}
          className="p-3 sm:p-3.5 flex items-center justify-between gap-3 cursor-pointer select-none hover:bg-muted/20 transition-colors"
        >
          <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
            <img
              src="/brand/usdc-token.svg"
              alt="USDC"
              width={26}
              height={26}
              className="rounded-full shrink-0 select-none shadow-sm opacity-90"
              style={{ width: 26, height: 26 }}
            />
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-[19px] sm:text-[22px] font-bold text-foreground tracking-tight fazer-num leading-none">
                {displayProtectedAmount}
              </span>
              <span className="text-[11px] sm:text-xs font-semibold text-muted-foreground">USDC</span>
              <span className="p-1 rounded-full bg-muted/80 text-muted-foreground border border-border/50 shrink-0">
                <Lock className="size-3.5 text-muted-foreground" />
              </span>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <div className="size-7 rounded-full bg-muted/60 hover:bg-muted text-muted-foreground grid place-items-center transition-colors">
              <ChevronDown
                className={cn(
                  "size-3.5 transition-transform duration-200",
                  expandedProtectedInfo && "rotate-180"
                )}
              />
            </div>
          </div>
        </div>

        {/* Expandable Explanation for Password Protected Funds */}
        <AnimatePresence>
          {expandedProtectedInfo && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.18, ease: "easeInOut" }}
              className="border-t fazer-hairline bg-muted/20 px-3.5 py-3 text-[12.5px] leading-relaxed text-muted-foreground"
            >
              <p>
                This <strong className="text-foreground font-semibold">{displayProtectedAmount} USDC</strong> is
                protected with passwords set by the senders. Please select each payment below and enter
                its password to claim.
              </p>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}

function persistClaimInFlight(summary: string) {
  writeFlowState(FLOW_KEYS.claim, { inFlight: { status: "pending", actionType: "claim", summary, startedAt: Date.now() } });
}

/** First-load placeholder for the summary banner: mirrors the pill layout so the page never
 * flashes "Nothing waiting" or a disabled Claim All before the first fetch resolves. */
function ClaimBannerSkeleton() {
  return (
    <div className="rounded-[22px] bg-gradient-to-b from-card to-muted/30 border border-border/80 shadow-xs overflow-hidden" aria-busy="true">
      <div className="p-3 sm:p-3.5 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
          <Skeleton className="size-[26px] rounded-full bg-muted" />
          <Skeleton className="h-4 w-16 rounded-full bg-muted" />
        </div>
        <Skeleton className="h-8 sm:h-9 w-20 rounded-full bg-muted shrink-0" />
      </div>
    </div>
  );
}

function MainnetClaimSummaryBanner({ onClaimed }: { onClaimed?: () => void }) {
  const { remote, reload } = useApi("/api/claim/linked", linkedClaimableResponse);
  const [busy, setBusy] = useState(false);
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  // Synchronous double-submit guards: state alone lets a fast second tap queue a repeat POST.
  const busyRef = useRef(false);
  const busyIdsRef = useRef<Set<string>>(new Set());
  const [sentPayments, setSentPayments] = useState<Record<string, string>>({});

  const [expandedClaimAll, setExpandedClaimAll] = useState(false);
  const [expandedProtectedInfo, setExpandedProtectedInfo] = useState(false);
  const [detailOpenId, setDetailOpenId] = useState<string | null>(null);

  const linkedAccounts = remote.status === "ready" ? remote.data.accounts : [];

  // All waiting payments across accounts, carrying asset + timing metadata
  const allWaitingPayments = linkedAccounts.flatMap((a) =>
    a.payments
      .filter((p) => !(p.id in sentPayments))
      .map((p) => ({
        platform: a.platform,
        id: p.id,
        receive: p.receive,
        token: (p.token ?? "USDC").toUpperCase(),
        requiresPassword: p.requiresPassword,
        senderHandle: p.sender?.handle ?? "sender",
        createdAt: p.createdAt,
        expiresAt: p.expiresAt,
      })),
  );

  const normalPayments = allWaitingPayments.filter((p) => !p.requiresPassword);
  const protectedPayments = allWaitingPayments.filter((p) => p.requiresPassword);
  const hasNormalWaiting = normalPayments.length > 0;

  const notifyStockWalletsChanged = () => {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event(TOKENIZED_STOCKS_CHANGED_EVENT));
      window.dispatchEvent(new Event(LINKED_CLAIMS_CHANGED_EVENT));
    }
  };

  // Reload immediately when any claim succeeds anywhere (banner or inbox)
  useEffect(() => {
    const onChanged = () => {
      setSentPayments({});
      reload();
    };
    window.addEventListener(LINKED_CLAIMS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(LINKED_CLAIMS_CHANGED_EVENT, onChanged);
  }, [reload]);

  async function claimOne(platform: (typeof normalPayments)[number]["platform"], id: string) {
    await apiRequest("/api/claim/linked", claimResponse, {
      method: "POST",
      body: JSON.stringify({ platform, paymentId: id }),
    });
  }

  async function handleClaimAll() {
    if (!hasNormalWaiting || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    persistClaimInFlight(`Claiming ${normalPayments.length} payments`);
    // One aggregated toast for the whole batch, updated in place on settle.
    const toastId = "claim-all";
    toast.loading(`Claiming ${normalPayments.length} payments...`, { id: toastId });
    try {
      for (const p of normalPayments) {
        await claimOne(p.platform, p.id);
        setSentPayments((prev) => ({ ...prev, [p.id]: p.receive }));
      }
      clearFlowState(FLOW_KEYS.claim);
      toast.success("All standard payments claimed to your Fazer wallet!", { id: toastId });
      notifyStockWalletsChanged();
      reload();
      onClaimed?.();
    } catch {
      toast.error("Couldn't claim payments. Try again in a moment.", { id: toastId });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function handleClaimSingle(p: (typeof normalPayments)[number], toastId = `claim-${p.id}`) {
    if (busyIdsRef.current.has(p.id)) return;
    busyIdsRef.current.add(p.id);
    setBusyIds((prev) => new Set([...prev, p.id]));
    persistClaimInFlight(`Claiming ${p.receive} ${p.token}`);
    toast.loading(`Claiming ${p.receive} ${p.token}...`, { id: toastId });
    try {
      await claimOne(p.platform, p.id);
      setSentPayments((prev) => ({ ...prev, [p.id]: p.receive }));
      clearFlowState(FLOW_KEYS.claim);
      toast.success(`${p.receive} ${p.token} claimed to your Fazer wallet!`, { id: toastId });
      notifyStockWalletsChanged();
      reload();
      onClaimed?.();
    } catch {
      toast.error("Couldn't claim payment. Try again in a moment.", { id: toastId });
    } finally {
      busyIdsRef.current.delete(p.id);
      setBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(p.id);
        return next;
      });
    }
  }

  // First-load: skeleton pills, never a false "Nothing waiting" + dead Claim All. A failed
  // first load gets the error/retry affordance; failed reloads keep the last good data.
  if (remote.status === "loading") return <ClaimBannerSkeleton />;
  if (remote.status === "failed") return <LoadFailed what="your claimable payments" error={remote.error} onRetry={reload} />;

  const toggleDetail = (id: string) => setDetailOpenId((prev) => (prev === id ? null : id));

  const detailStrip = (p: (typeof normalPayments)[number]) => (
    <AnimatePresence key={`${p.id}-detail`}>
      {detailOpenId === p.id && (
        <motion.div
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: "auto" }}
          exit={{ opacity: 0, height: 0 }}
          transition={{ duration: 0.16, ease: "easeInOut" }}
          className="overflow-hidden"
        >
          <p className="px-1 pb-1 pt-0.5 fazer-meta truncate">
            From @{p.senderHandle} · Sent {formatClaimRelativeTime(p.createdAt)} · Expires {formatClaimExpiry(p.expiresAt)}
          </p>
        </motion.div>
      )}
    </AnimatePresence>
  );

  return (
    <div className="flex flex-col gap-2 sm:gap-2.5">
      {/* 1. Standard assets available to claim: overlapping logos + Claim All */}
      <div className="rounded-[22px] bg-gradient-to-b from-card to-muted/30 border border-border/80 shadow-xs overflow-hidden">
        <div
          onClick={() => setExpandedClaimAll((prev) => !prev)}
          className="p-3 sm:p-3.5 flex items-center justify-between gap-3 cursor-pointer select-none hover:bg-muted/20 transition-colors"
        >
          <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
            <AssetLogoStack tokens={normalPayments.map((p) => p.token)} />
            <span className="text-[12px] font-semibold text-muted-foreground">
              {normalPayments.length === 0 ? "Nothing waiting" : `${normalPayments.length} waiting`}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handleClaimAll();
              }}
              disabled={busy || !hasNormalWaiting}
              aria-busy={busy || undefined}
              className={cn(
                "rounded-full h-8 sm:h-9 px-4 text-xs sm:text-[13px] font-semibold transition-all active:scale-95 cursor-pointer inline-flex items-center gap-1.5",
                hasNormalWaiting
                  ? "bg-theme-btn text-white hover:brightness-110"
                  : "bg-muted text-muted-foreground/60 cursor-not-allowed opacity-50",
              )}
            >
              {busy ? <><RotateCw className="size-3.5 animate-spin" aria-hidden="true" /><span>Claiming...</span></> : "Claim All"}
            </button>
            <ChevronDown
              className={cn(
                "size-3.5 text-muted-foreground transition-transform",
                expandedClaimAll && "rotate-180",
              )}
            />
          </div>
        </div>

        {/* Level 1: every individual claimable asset row */}
        <AnimatePresence>
          {expandedClaimAll && (
            <motion.div
              initial={{ opacity: 0, height: 1 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.18, ease: "easeInOut" }}
              className="border-t fazer-hairline bg-muted/20 px-3.5 py-2.5 flex flex-col gap-1 max-h-[260px] overflow-y-auto overscroll-contain thin-scrollbar"
            >
              {normalPayments.length === 0 ? (
                <p className="fazer-meta py-1">No standard payments waiting.</p>
              ) : (
                groupClaimsByToken(normalPayments).map((group) => (
                  <div key={group.token} className="flex flex-col">
                    <div
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleDetail(group.token);
                      }}
                      className="flex items-center justify-between gap-3 py-1.5 cursor-pointer select-none rounded-xl px-1 hover:bg-muted/50 transition-colors"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <AssetTokenIcon symbol={group.token} size={24} className="size-6 select-none" />
                        <span className="text-[13px] font-semibold text-foreground fazer-num whitespace-nowrap truncate">
                          {group.totalAmount} {group.token}
                        </span>
                        {group.items.length > 1 && (
                          <span className="px-1.5 py-0.5 rounded-full bg-muted/80 border border-border/50 text-[10px] font-semibold text-muted-foreground shrink-0">
                            {group.items.length} senders
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          (async () => {
                            // Shared toast id: one aggregated toast morphs through the batch.
                            const groupToastId = `claim-group-${group.token}`;
                            for (const p of group.items) {
                              await handleClaimSingle(p, groupToastId);
                            }
                          })();
                        }}
                        disabled={group.items.every((p) => busyIds.has(p.id))}
                        aria-busy={group.items.every((p) => busyIds.has(p.id)) || undefined}
                        className="px-3 py-1 rounded-full text-[11.5px] font-semibold bg-theme-btn text-white hover:brightness-110 active:scale-95 transition-all cursor-pointer shrink-0 disabled:opacity-50 inline-flex items-center gap-1"
                      >
                        {group.items.every((p) => busyIds.has(p.id)) ? (
                          <>
                            <RotateCw className="size-3 animate-spin" aria-hidden="true" />
                            <span>Claiming</span>
                          </>
                        ) : (
                          "Claim"
                        )}
                      </button>
                    </div>
                    <AnimatePresence>
                      {detailOpenId === group.token && (
                        <motion.div
                          initial={{ opacity: 0, height: 0 }}
                          animate={{ opacity: 1, height: "auto" }}
                          exit={{ opacity: 0, height: 0 }}
                          transition={{ duration: 0.16, ease: "easeInOut" }}
                          className="overflow-hidden"
                        >
                          {group.items.length === 1 ? (
                            <p className="px-1 pb-1 pt-0.5 fazer-meta truncate">
                              From @{group.items[0].senderHandle} · Sent {formatClaimRelativeTime(group.items[0].createdAt)} · Expires {formatClaimExpiry(group.items[0].expiresAt)}
                            </p>
                          ) : (
                                                        <div className="mt-1.5 space-y-1.5 pl-1 pb-1">
                              {group.items.map((p) => (
                                <div
                                  key={p.id}
                                  className="flex items-center justify-between gap-2.5 rounded-xl bg-muted/45 dark:bg-white/[0.04] px-3 py-2"
                                >
                                  <div className="min-w-0 flex-1">
                                    <p className="whitespace-nowrap text-[12.5px] font-semibold fazer-num text-foreground leading-tight">
                                      {p.receive} {group.token}
                                    </p>
                                    <p className="mt-0.5 truncate fazer-meta leading-tight">
                                      From @{p.senderHandle.replace(/^@/, "")} · {formatClaimRelativeTime(p.createdAt)} · Exp {formatClaimExpiry(p.expiresAt).replace(/^in /, "")}
                                    </p>
                                  </div>
                                  <button
                                    type="button"
                                    disabled={busyIds.has(p.id)}
                                    aria-busy={busyIds.has(p.id) || undefined}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handleClaimSingle(p);
                                    }}
                                    className="shrink-0 h-7 px-3 rounded-full bg-theme-btn text-white text-[11px] font-semibold hover:brightness-110 active:scale-95 transition-all cursor-pointer disabled:opacity-50 inline-flex items-center gap-1"
                                  >
                                    {busyIds.has(p.id) ? (
                                      <>
                                        <RotateCw className="size-3 animate-spin" aria-hidden="true" />
                                        <span>Claiming</span>
                                      </>
                                    ) : (
                                      "Claim"
                                    )}
                                  </button>
                                </div>
                              ))}
                            </div>
                          )}
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                ))
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* 2. Locked / escrow assets: overlapping logos + lock badge + expandable rows */}
      {protectedPayments.length > 0 && (
        <div className="rounded-[22px] bg-gradient-to-b from-card to-muted/20 border border-border/80 shadow-xs overflow-hidden">
          <div
            onClick={() => setExpandedProtectedInfo((prev) => !prev)}
            className="p-3 sm:p-3.5 flex items-center justify-between gap-3 cursor-pointer select-none hover:bg-muted/20 transition-colors"
          >
            <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
              <AssetLogoStack tokens={protectedPayments.map((p) => p.token)} />
              <span className="p-1 rounded-full bg-muted/80 text-muted-foreground border border-border/50 shrink-0">
                <Lock className="size-3.5" />
              </span>
              <span className="text-[12.5px] font-semibold text-foreground">Password protected</span>
            </div>
            <div className="size-7 rounded-full bg-muted/60 text-muted-foreground grid place-items-center shrink-0">
              <ChevronDown
                className={cn(
                  "size-3.5 transition-transform duration-200",
                  expandedProtectedInfo && "rotate-180",
                )}
              />
            </div>
          </div>

          <AnimatePresence>
            {expandedProtectedInfo && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                transition={{ duration: 0.18, ease: "easeInOut" }}
                className="border-t fazer-hairline bg-muted/20 px-3.5 py-2.5 flex flex-col gap-1 max-h-[260px] overflow-y-auto overscroll-contain thin-scrollbar"
              >
                {protectedPayments.map((p) => (
                  <div key={p.id} className="flex flex-col">
                    <div
                      onClick={() => toggleDetail(p.id)}
                      className="flex items-center justify-between gap-3 py-1.5 cursor-pointer select-none rounded-xl px-1 hover:bg-muted/50 transition-colors"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <AssetTokenIcon symbol={p.token} size={24} className="size-6 select-none" />
                        <span className="text-[13px] font-semibold text-foreground fazer-num truncate">
                          {p.receive} {p.token}
                        </span>
                      </div>
                      <Lock className="size-3.5 text-muted-foreground shrink-0" />
                    </div>
                    {detailStrip(p)}
                  </div>
                ))}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      )}
    </div>
  );
}

export function ClaimSummaryBanner({ onClaimed }: { onClaimed?: () => void }) {
  const [mode] = useNetworkMode();
  return mode === "mainnet" ? <MainnetClaimSummaryBanner onClaimed={onClaimed} /> : <TestnetClaimSummaryBanner onClaimed={onClaimed} />;
}

export function ClaimDrawer({
  isOpen,
  onClose,
}: {
  isOpen: boolean;
  onClose: () => void;
}) {
  const surface = useExtensionSurface();
  const [drawerMode] = useNetworkMode();
  const waitingTitle = drawerMode === "mainnet" ? "Waiting For You" : "USDC Waiting For You";
  const mounted = useIsMounted();
  const router = useRouter();
  const [view, setView] = useState<"claim" | "refunds">("claim");

  // Reset to the claim inbox each time the drawer opens (render-adjust pattern)
  const [wasOpen, setWasOpen] = useState(isOpen);
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen);
    if (isOpen) setView("claim");
  }

  const openFullRefunds = () => {
    onClose();
    router.push(withSurface("/refunds", surface));
  };

  // Lock background body scroll and hide bottom navigation bar when drawer is open without scrollbar layout jump
  useLockBodyScroll(isOpen);

  // Close on Escape key press
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isOpen) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  if (!mounted) return null;

  return (
    <DrawerPortal isOpen={isOpen} onClose={onClose} zIndex="z-[100]">
      {/* Smooth slide-up bottom drawer card: strictly 80% viewport height */}
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label={waitingTitle}
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
        className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[32px] overflow-hidden h-[80dvh] max-h-[80dvh] flex flex-col transform-gpu"
      >
        {/* Top native drag handle pill */}
        <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 mb-1 shrink-0" />

        {/* Header */}
        <div className="flex items-center justify-between px-5 py-2.5 border-b border-border/40 shrink-0 min-h-[54px] gap-2">
          {view === "refunds" ? (
            <>
              <button
                type="button"
                onClick={() => setView("claim")}
                aria-label="Back"
                className="size-8 rounded-full bg-muted/80 hover:bg-muted text-muted-foreground hover:text-foreground grid place-items-center transition-colors shrink-0 cursor-pointer"
              >
                <ArrowLeft className="size-4 stroke-[2.2]" />
              </button>
              <h2 className="text-[15px] font-semibold text-foreground tracking-tight flex-1 min-w-0">
                Refunds
              </h2>
            </>
          ) : (
            <h2 className="text-[15px] font-semibold text-foreground tracking-tight flex-1 min-w-0">
              {waitingTitle}
            </h2>
          )}

          <div className="flex items-center gap-1.5 ml-auto">
            {/* Expand to the full-screen /refunds page */}
            {view === "refunds" ? (
              <button
                type="button"
                onClick={openFullRefunds}
                aria-label="Open full page"
                title="Open full page"
                className="size-8 rounded-full bg-muted/80 hover:bg-muted text-muted-foreground hover:text-foreground grid place-items-center transition-colors shrink-0 cursor-pointer"
              >
                <Maximize2 className="size-3.5" />
              </button>
            ) : null}

            {/* Close Button */}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="size-8 rounded-full bg-muted/80 hover:bg-muted text-muted-foreground hover:text-foreground grid place-items-center transition-colors shrink-0 cursor-pointer"
            >
              <X className="size-4" />
            </button>
          </div>
        </div>

        {/* Content area */}
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 sm:px-6 pb-6 pt-3 flex flex-col gap-4 thin-scrollbar">
          {view === "refunds" ? (
            <Suspense fallback={<RefundsSkeleton />}>
              <RefundsContent variant="wizard" />
            </Suspense>
          ) : (
            <Suspense fallback={<ClaimSkeleton />}>
              <ClaimInbox onClaimed={onClose} onCheckRefunds={() => setView("refunds")} />
            </Suspense>
          )}
        </div>
      </motion.div>
    </DrawerPortal>
  );
}
