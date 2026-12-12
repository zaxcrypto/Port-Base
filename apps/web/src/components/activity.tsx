"use client";

import {
  ArrowUpRight,
  Check,
  ChevronDown,
  Copy,
  EyeOff,
  Lock,
  RotateCw,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { useRef, useState } from "react";
import { BlockedUserBadge } from "@/components/blocked-user-badge";
import { toast } from "@/components/dynamic-island-toast";
import { PlatformAvatar } from "@/components/platform-avatar";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { afterFee } from "@/lib/amount";
import { paymentResponse, paymentsResponse, type Payment } from "@/lib/api/contract";
import { apiRequest } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/messages";
import { useApi } from "@/lib/api/use-api";
import { chainInfo, explorerName, txUrl } from "@/lib/explorer";
import { primaryChainIdForMode } from "@/lib/chain";
import { useNetworkMode } from "@/lib/network-mode-client";
import { CompactPagination } from "@/components/ui/compact-pagination";
import { comesBack, describePayment, refundReady } from "@/lib/payment-labels";
import { atHandle, handleLabel } from "@/lib/platforms";
import { cn } from "@/lib/utils";

const PAGE_SIZE = 10;
const usdc = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 });

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

function shortMiddle(value: string, head = 8, tail = 6): string {
  if (value.length <= head + tail + 3) return value;
  return `${value.slice(0, head)}...${value.slice(-tail)}`;
}

/** A wallet address on a row: `0x1234…abcd` on EVM, first 4…last 4 on Solana. */
function shortAddress(value: string): string {
  return value.startsWith("0x") ? shortMiddle(value, 6, 4) : shortMiddle(value, 4, 4);
}

/** A transaction hash: "0x" + first 4 … last 4 is enough to recognize it, copy and the explorer carry the rest. */
function shortHash(value: string): string {
  return shortMiddle(value, 6, 4);
}

function DetailLinkHashRow({
  label,
  display,
  copyValue,
  href,
  hrefLabel,
  copyKey,
  copiedKey,
  onCopy,
}: {
  label: string;
  display: string;
  copyValue: string;
  href: string;
  hrefLabel: string;
  copyKey: string;
  copiedKey: string | null;
  onCopy: (key: string, value: string, label: string) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-muted-foreground">{label}</span>
      <div className="flex items-center gap-1.5 fazer-mono text-foreground font-medium">
        <span className="truncate">{display}</span>
        <button
          type="button"
          onClick={() => onCopy(copyKey, copyValue, label)}
          className="hover:text-foreground/80 transition-colors p-0.5 rounded cursor-pointer shrink-0"
          title={`Copy ${label.toLowerCase()}`}
          aria-label={`Copy ${label.toLowerCase()}`}
        >
          {copiedKey === copyKey ? (
            <Check className="size-3.5 text-success" />
          ) : (
            <Copy className="size-3.5 text-muted-foreground" />
          )}
        </button>
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          title={hrefLabel}
          aria-label={hrefLabel}
          className="hover:text-foreground/80 transition-colors p-0.5 rounded text-muted-foreground hover:text-foreground shrink-0"
        >
          <ArrowUpRight className="size-3.5" aria-hidden="true" />
        </a>
      </div>
    </div>
  );
}

/** One payment: collapsed into a single clean line (Direction + Who & Amount), expanding down to show full transaction details. */
function PaymentRow({
  payment,
  expanded,
  onToggle,
  onChanged,
}: {
  payment: Payment;
  expanded: boolean;
  onToggle: () => void;
  onChanged: () => void;
}) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [refunding, setRefunding] = useState(false);
  const [networkMode] = useNetworkMode();
  const primaryChain = primaryChainIdForMode(networkMode);
  const label = describePayment(payment);
  // What moved for this wallet: all of it out of the sender's, and what's left after any fee into the recipient's.
  const amount = payment.direction === "received" ? afterFee(payment.amount, payment.fee) : payment.amount;
  const back =
    payment.route === "escrow" && payment.status === "held" && payment.direction === "sent"
      ? comesBack(payment.expiresAt)
      : null;
  // Once the claim window closes the contract only refunds to the sender; the sender can reclaim
  // right away instead of waiting for the refund cron to notice.
  const refundable =
    payment.route === "escrow" &&
    payment.status === "held" &&
    payment.direction === "sent" &&
    refundReady(payment.expiresAt);
  const peer = payment.peer ?? null;
  const walletTo = payment.route === "wallet" ? payment.to : null;
  // The full untruncated handle for the details view; the collapsed row shows it with its own
  // ellipsis so "Sent to" and as much of the handle as fits always stay readable.
  const whoFull = payment.counterparty
    ? atHandle(payment.counterparty.platform, payment.counterparty.handle)
    : peer
      ? `@${peer.username}`
      : walletTo
        ? shortAddress(walletTo)
        : label.who;
  const who = whoFull.length > 24 ? `${whoFull.slice(0, 22)}…` : whoFull;
  const whoDetail = payment.counterparty
    ? handleLabel(payment.counterparty.platform, payment.counterparty.handle)
    : whoFull;
  const whoCopy = payment.counterparty ? payment.counterparty.handle : peer ? `@${peer.username}` : walletTo;
  const isSent = payment.direction === "sent";
  const isSwap = payment.route === "swap";

  const isEscrow = payment.route === "escrow";
  const requiresPassword = isEscrow && Boolean(payment.requiresPassword);
  const isPrivate = isEscrow && Boolean(payment.isPrivate);
  const claimTxHash = isEscrow ? payment.claimTxHash : undefined;
  const claimChain = isEscrow ? (payment.claimChain ?? null) : null;
  const claimBridgeTxHash = isEscrow ? (payment.claimBridgeTxHash ?? null) : null;
  // Where the payment's tx lives: a Fazer transfer's own chain; social payments, their claims and the
  // claim's CCTP burn all happen on Arc (claim-bridge.ts), only the claim's destination differs.
  const chain = payment.route === "fazer" || payment.route === "wallet" || payment.route === "swap" ? payment.chain : primaryChain;
  const net = chainInfo(chain, networkMode);
  const claimedElsewhere = Boolean(claimChain && claimChain !== primaryChain);
  const returnTimeText = back?.text ? back.text.replace(/^Comes back in /i, "") : null;

  // Row logo: a social counterparty keeps its platform mark; a Fazer peer shows their avatar;
  // anything else is Fazer itself, never the old "assume X" fallback.
  const avatar = payment.counterparty ? (
    <PlatformAvatar platform={payment.counterparty.platform} size={34} />
  ) : payment.route === "wallet" ? (
    <span className="size-[34px] rounded-full shrink-0 shadow-xs select-none bg-white dark:bg-slate-800 border border-border/60 flex items-center justify-center">
      <img src={net.icon} alt="" width={20} height={20} className="size-5 object-contain" />
    </span>
  ) : (
    <img
      src={peer?.avatarUrl ?? "/brand/fazer-icon-3d.svg?v=2"}
      alt=""
      width={34}
      height={34}
      className="size-[34px] rounded-full shrink-0 shadow-xs select-none object-cover bg-muted"
    />
  );

  const handleCopy = (key: string, value: string, copyLabel: string) => {
    void navigator.clipboard?.writeText(value);
    setCopiedKey(key);
    toast.success(`${copyLabel} copied`);
    setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev));
    }, 2000);
  };

  const reclaim = async () => {
    if (refunding) return;
    setRefunding(true);
    try {
      await apiRequest(`/api/payments/${payment.id}/refund`, paymentResponse, { method: "POST" });
      toast.success("Refund on its way back to you");
      onChanged();
    } catch (error) {
      toast.error(errorMessage(error, "Couldn't start the refund. Try again."));
    } finally {
      setRefunding(false);
    }
  };

  return (
    <li
      className={cn(
        "rounded-[20px] transition-all duration-200 overflow-hidden border",
        expanded
          ? "bg-slate-50/80 dark:bg-secondary/60 border-border/90 shadow-xs"
          : "bg-muted/30 hover:bg-muted/50 border-border/60 hover:border-border/80",
      )}
    >
      {/* Clean 2-line collapsed row (mirrors Notifications): handle stays readable at a glance */}
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className="flex w-full items-center justify-between gap-2.5 px-3 py-2.5 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring cursor-pointer select-none"
      >
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          {avatar}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="min-w-0 truncate text-[13.5px] sm:text-[14px] font-semibold tracking-tight text-foreground leading-tight">
                {who}
              </span>
              {(payment as { isBlocked?: boolean }).isBlocked && <BlockedUserBadge />}
            </div>
            <p className="mt-0.5 truncate fazer-meta leading-tight">
              {isSwap ? "Swap" : isSent ? "Sent" : "Received"} · {label.status}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <span
            className={cn(
              "text-[13.5px] sm:text-[14px] font-bold tracking-tight whitespace-nowrap fazer-num",
              label.tone === "failed"
                ? "text-muted-foreground line-through"
                : label.tone === "muted"
                  ? "text-muted-foreground"
                  : isSent
                    ? "text-foreground"
                    : "text-success",
            )}
          >
            {label.sign}
            {usdc.format(Number(amount))}{" "}
            <span className="text-[11.5px] font-semibold text-muted-foreground">{payment.token ?? "USDC"}</span>
          </span>
          <ChevronDown
            className={cn(
              "size-4 text-muted-foreground/60 transition-transform duration-200 shrink-0",
              expanded && "rotate-180 text-foreground",
            )}
            aria-hidden="true"
          />
        </div>
      </button>

      {/* Smooth downside expand accordion */}
      <AnimatePresence initial={false}>
        {expanded ? (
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
                  {payment.status === "completed" || payment.status === "claimed" ? (
                    <span className="text-success inline-flex items-center gap-1">
                      <Check className="size-3.5 stroke-[2.5]" /> {label.status}
                    </span>
                  ) : payment.status === "pending" ? (
                    <span className="text-[#0284c7] dark:text-[#38bdf8] inline-flex items-center gap-1.5 font-semibold">
                      <RotateCw className="size-3.5 animate-spin stroke-[2.2]" /> {label.status}
                    </span>
                  ) : (
                    <span>{label.status}</span>
                  )}
                </span>
              </div>

              {whoCopy ? (
                <div className="flex items-center justify-between gap-3">
                  <span className="text-muted-foreground shrink-0">{isSent ? "To" : "From"}</span>
                  <button
                    type="button"
                    onClick={() => handleCopy(`who-${payment.id}`, whoCopy, isSent ? "Recipient" : "Sender")}
                    className={cn(
                      "inline-flex items-center gap-1.5 min-w-0 font-semibold text-foreground hover:opacity-80 cursor-pointer",
                      walletTo && "fazer-mono",
                    )}
                  >
                    <span className="min-w-0 truncate">{whoDetail}</span>
                    {copiedKey === `who-${payment.id}` ? (
                      <Check className="size-3.5 shrink-0 text-success" />
                    ) : (
                      <Copy className="size-3.5 shrink-0 text-muted-foreground" />
                    )}
                  </button>
                </div>
              ) : null}

              {requiresPassword || isPrivate ? (
                <div className="flex items-center justify-between gap-3">
                  <span className="text-muted-foreground shrink-0">Payment Protection</span>
                  <div className="flex items-center gap-1.5 flex-wrap justify-end">
                    {requiresPassword ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-muted/80 text-foreground border border-border/60">
                        <Lock className="size-3 text-muted-foreground" aria-hidden="true" />
                        Password
                      </span>
                    ) : null}
                    {isPrivate ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-muted/80 text-foreground border border-border/60">
                        <EyeOff className="size-3 text-muted-foreground" aria-hidden="true" />
                        Private
                      </span>
                    ) : null}
                  </div>
                </div>
              ) : null}

              <div className="flex items-center justify-between gap-3">
                <span className="text-muted-foreground">Network</span>
                <div className="flex items-center gap-1.5 font-medium text-foreground">
                  <img src={net.icon} alt="" width={16} height={16} className="size-4 shrink-0 object-contain" />
                  <span>{net.name}</span>
                </div>
              </div>

              {isSwap ? (
                <div className="flex items-center justify-between gap-3">
                  <span className="text-muted-foreground">Received</span>
                  <span className="font-semibold text-success fazer-num">
                    +{usdc.format(Number(payment.buyAmount))} {payment.buyToken}
                  </span>
                </div>
              ) : null}

              {claimedElsewhere && claimChain ? (
                <div className="flex items-center justify-between gap-3">
                  <span className="text-muted-foreground">Claimed to</span>
                  <div className="flex items-center gap-1.5 font-medium text-foreground">
                    <img src={chainInfo(claimChain, networkMode).icon} alt="" width={16} height={16} className="size-4 shrink-0 object-contain" />
                    <span>{chainInfo(claimChain, networkMode).name}</span>
                  </div>
                </div>
              ) : null}

              <div className="flex items-center justify-between gap-3">
                <span className="text-muted-foreground">Date and Time</span>
                <span className="font-medium text-foreground fazer-num">
                  {formatDateTime(payment.createdAt)}
                </span>
              </div>

              {payment.txHash ? (
                <DetailLinkHashRow
                  label="Transaction Hash"
                  display={shortHash(payment.txHash)}
                  copyValue={payment.txHash}
                  href={txUrl(payment.txHash, chain, networkMode)}
                  hrefLabel={`View on ${explorerName(chain)}`}
                  copyKey={`tx-${payment.id}`}
                  copiedKey={copiedKey}
                  onCopy={handleCopy}
                />
              ) : (
                <div className="flex items-center justify-between gap-3">
                  <span className="text-muted-foreground">Transaction Hash</span>
                  <span className="text-muted-foreground">Pending on-chain</span>
                </div>
              )}

              {claimTxHash ? (
                <DetailLinkHashRow
                  label="Claim Tx Hash"
                  display={shortHash(claimTxHash)}
                  copyValue={claimTxHash}
                  href={txUrl(claimTxHash, primaryChain, networkMode)}
                  hrefLabel={`View claim transaction on ${explorerName(primaryChain)}`}
                  copyKey={`claim-tx-${payment.id}`}
                  copiedKey={copiedKey}
                  onCopy={handleCopy}
                />
              ) : null}

              {claimBridgeTxHash ? (
                <DetailLinkHashRow
                  label="Bridge Tx Hash"
                  display={shortHash(claimBridgeTxHash)}
                  copyValue={claimBridgeTxHash}
                  href={txUrl(claimBridgeTxHash, primaryChain, networkMode)}
                  hrefLabel={`View bridge transaction on ${explorerName(primaryChain)}`}
                  copyKey={`bridge-tx-${payment.id}`}
                  copiedKey={copiedKey}
                  onCopy={handleCopy}
                />
              ) : null}

              {payment.route === "escrow" && payment.claimCode ? (
                <div className="flex items-center justify-between gap-3">
                  <span className="text-muted-foreground">{payment.replyClaim ? "Reply Code" : "Code"}</span>
                  <button
                    type="button"
                    onClick={() => handleCopy(`code-${payment.id}`, `#${payment.claimCode}`, payment.replyClaim ? "Reply code" : "Code")}
                    className="inline-flex items-center gap-1.5 fazer-mono font-semibold text-foreground hover:opacity-80 cursor-pointer"
                  >
                    <span>#{payment.claimCode}</span>
                    {copiedKey === `code-${payment.id}` ? (
                      <Check className="size-3.5 text-success" />
                    ) : (
                      <Copy className="size-3.5 text-muted-foreground" />
                    )}
                  </button>
                </div>
              ) : null}

              {/* Bottom notice & quick claim link copy when funds haven't been claimed yet; once the
                  claim window closes, a reclaim action the sender can fire right away instead. */}
              {back && (returnTimeText || refundable) ? (
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-muted/80 dark:bg-white/10 px-3.5 py-2.5 text-[12px] font-medium text-foreground dark:text-white">
                  <span>{refundable ? "Claim window ended · Funds come back to you" : `User not claimed yet · Funds return in ${returnTimeText}`}</span>
                  {refundable ? (
                    <button
                      type="button"
                      onClick={() => void reclaim()}
                      disabled={refunding}
                      className="inline-flex items-center gap-1.5 h-7 px-3 rounded-full text-[11.5px] font-semibold bg-primary text-primary-foreground shadow-[0_2px_10px_rgba(0,0,0,0.12)] hover:bg-primary/90 active:scale-95 transition-all cursor-pointer shrink-0 disabled:opacity-60 disabled:cursor-not-allowed disabled:active:scale-100"
                    >
                      {refunding ? (
                        <>
                          <RotateCw className="size-3 animate-spin" />
                          <span>Reclaiming…</span>
                        </>
                      ) : (
                        <span>Reclaim {(payment.token ?? "USDC").toUpperCase()}</span>
                      )}
                    </button>
                  ) : isEscrow && payment.claimUrl ? (
                    <button
                      type="button"
                      onClick={() => handleCopy(`cta-${payment.id}`, payment.claimUrl!, "Claim link")}
                      className="inline-flex items-center gap-1.5 h-7 px-3 rounded-full text-[11.5px] font-semibold bg-theme-btn text-white hover:opacity-95 active:scale-95 transition-all cursor-pointer shrink-0"
                    >
                      {copiedKey === `cta-${payment.id}` ? (
                        <>
                          <Check className="size-3 text-success" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="size-3" />
                          <span>Copy Claim Link</span>
                        </>
                      )}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </li>
  );
}

function Empty() {
  return (
    <div className="flex flex-col items-center py-9 text-center">
      <span aria-hidden="true" className="relative grid size-16 place-items-center">
        <span className="absolute inset-0 rounded-full border border-dashed border-input" />
        <span className="dot-sphere size-4" />
      </span>
      <p className="mt-4 font-semibold tracking-[-0.01em]">No payments yet</p>
      <p className="mt-1 max-w-[34ch] text-sm text-pretty text-muted-foreground">
        Money you send and receive shows up here, with anything still waiting to be claimed.
      </p>
    </div>
  );
}

/**
 * Sent and received payments from `GET /api/payments`, newest first. With `limit`, shows the latest few
 * and links to the full list, in a new tab with `newTab` (from the extension's side panel).
 */
export function ActivityList({ limit, newTab = false, inDrawer = false }: { limit?: number; newTab?: boolean; inDrawer?: boolean }) {
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = limit ?? PAGE_SIZE;
  const path = `/api/payments?page=${limit ? 1 : currentPage}&pageSize=${pageSize}`;
  const topRef = useRef<HTMLDivElement>(null);
  const goToPage = (next: number) => {
    setCurrentPage(next);
    topRef.current?.scrollIntoView({ block: "start" });
  };

  return (
    <>
      <div ref={topRef} aria-hidden="true" className="scroll-mt-4" />
      {/* key remounts the page fetch on page change: skeleton rows hold the height instead of the
          previous page's rows showing under a new page number. */}
      <PaymentPage key={path} path={path} limit={limit} newTab={newTab} inDrawer={inDrawer} page={currentPage} goToPage={goToPage} />
    </>
  );
}

function PaymentPage({
  path,
  limit,
  newTab,
  inDrawer,
  page,
  goToPage,
}: {
  path: string;
  limit?: number;
  newTab: boolean;
  inDrawer: boolean;
  page: number;
  goToPage: (next: number) => void;
}) {
  const { remote, reload } = useApi(path, paymentsResponse);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const skeletonRows = (
    <ul aria-busy="true" className={cn("space-y-2", !inDrawer && "mt-2")}>
      {Array.from({ length: limit ? Math.min(limit, 3) : PAGE_SIZE }, (_, i) => (
        <li key={i} className="flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-[20px] bg-muted/20 border border-border/40">
          <div className="flex items-center gap-2.5">
            <Skeleton className="size-[34px] rounded-full bg-muted" />
            <div className="space-y-1.5">
              <Skeleton className="h-3.5 w-28 rounded-full bg-muted" />
              <Skeleton className="h-2.5 w-20 rounded-full bg-muted" />
            </div>
          </div>
          <Skeleton className="h-4 w-20 rounded-full bg-muted" />
        </li>
      ))}
    </ul>
  );

  if (remote.status === "loading") return skeletonRows;

  if (remote.status === "failed") {
    return (
      <div role="alert" className="mt-4 rounded-2xl bg-muted/70 p-4">
        <p className="font-semibold tracking-[-0.01em]">Couldn&apos;t load your activity</p>
        <p className="mt-1 text-sm text-pretty text-muted-foreground">
          {errorMessage(remote.error, "Fazer couldn't load your payments just now. Try again in a moment.")}
        </p>
        <Button variant="secondary" size="sm" className="mt-3" onClick={reload}>
          <RotateCw aria-hidden="true" />
          Try again
        </Button>
      </div>
    );
  }

  const { payments: shown, total } = remote.data;
  if (total === 0) return <Empty />;

  const totalPages = limit ? 1 : Math.max(1, Math.ceil(total / PAGE_SIZE));
  const validPage = Math.min(page, totalPages);

  return (
    <div className={cn("space-y-3", !limit && !inDrawer && "pb-28 xl:pb-6")}>
      {!limit ? (
        <p className="fazer-meta whitespace-nowrap truncate">
          {total} transaction{total === 1 ? "" : "s"}
        </p>
      ) : null}
      <ul className={cn("space-y-2", !inDrawer && "mt-2")}>
        {shown.map((payment) => (
          <PaymentRow
            key={payment.id}
            payment={payment}
            expanded={expandedId === payment.id}
            onToggle={() => setExpandedId((prev) => (prev === payment.id ? null : payment.id))}
            onChanged={reload}
          />
        ))}
      </ul>

      {!limit ? (
        <CompactPagination
          page={validPage}
          totalPages={totalPages}
          onChange={goToPage}
          className="mt-3 pt-3 pb-1 border-t fazer-hairline"
        />
      ) : null}

      {limit && total > limit ? (
        <Button asChild variant="secondary" size="lg" className="mt-3 w-full">
          {newTab ? (
            <a href="/activity" target="_blank" rel="noopener">
              See all {total} payments
              <ArrowUpRight aria-hidden="true" />
            </a>
          ) : (
            <Link href="/activity" prefetch={false}>See all {total} payments</Link>
          )}
        </Button>
      ) : null}
    </div>
  );
}
