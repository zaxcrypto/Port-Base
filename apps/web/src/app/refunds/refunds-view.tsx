"use client";

import {
  AlertCircle,
  ArrowUpRight,
  Check,
  ChevronDown,
  Clock3,
  Copy,
  RotateCcw,
  RotateCw,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import Image from "next/image";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { DrawerPortal } from "@/components/drawer-shell";
import { WizardFooter } from "@/components/wizard-footer";
import { toast } from "@/components/dynamic-island-toast";
import { PlatformAvatar } from "@/components/platform-avatar";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { apiRequest } from "@/lib/api/client";
import {
  paymentResponse,
  refundsResponse,
  type RefundItem,
  type RefundPageItem,
  type RefundsResponse,
} from "@/lib/api/contract";
import { errorMessage } from "@/lib/api/messages";
import { chainInfo, explorerName, txUrl } from "@/lib/explorer";
import { commaDecimal, primaryChainIdForMode } from "@/lib/chain";
import { formatUnits } from "viem";
import { useNetworkMode } from "@/lib/network-mode-client";
import { AssetTokenIcon } from "@/components/asset-token-icon";
import { AssetLogoStack } from "@/components/claim-assets";
import { STACKED_CARD_CLASS, STACKED_CARD_OVERLAP } from "@/lib/stacked-card";
import { registryEntryBySymbol } from "@/lib/tokenized-stock-registry";
import { TOKENIZED_STOCKS_CHANGED_EVENT } from "@/lib/tokenized-stocks";
import { PLATFORMS, PLATFORM_NAMES, type Platform } from "@/lib/platforms";
import { cn } from "@/lib/utils";

type FilterKey = "all" | "ready" | "waiting" | "refunded";
type LoadPhase = "initial" | "replace" | "append" | "ready" | "failed";

const PAGE_SIZE = 10;

const usdc = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 });

const PLATFORM_ICON: Record<Platform, string> = {
  x: "/brand/x.svg",
  farcaster: "/brand/farcaster.svg",
  github: "/brand/github.svg",
  discord: "/brand/discord.svg",
  telegram: "/brand/telegram.svg",
  google: "/brand/google.svg",
};

function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

function formatShortDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

/** "3d 4h" / "22h 22m" / "9m" / "soon" for pending countdowns. */
function timeLeft(expiresAt: string, now: number): string {
  const ms = Date.parse(expiresAt) + 60_000 - now;
  if (ms <= 0) return "soon";
  const m = Math.floor(ms / 60_000);
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m % 60}m`;
  return `${Math.max(1, m)}m`;
}

function shortHash(value: string): string {
  if (value.length <= 13) return value;
  return `${value.slice(0, 6)}...${value.slice(-4)}`;
}

const shortAddr = (a: string | null) => (a ? `${a.slice(0, 6)}...${a.slice(-4)}` : null);
const fmtUnits = (units: bigint) => usdc.format(Number(units) / 1_000_000);
/** A base-unit amount in the token's own decimals (USDC stays byte-identical). */
const fmtTokenUnits = (units: bigint, decimals: number) =>
  decimals === 6 ? fmtUnits(units) : commaDecimal(formatUnits(units, decimals));
const fmtItemAmount = (item: RefundItem) => fmtTokenUnits(BigInt(item.units), item.decimals ?? 6);
const itemSymbol = (item: RefundItem) => {
  const raw = item.token ?? "USDC";
  return registryEntryBySymbol(raw)?.bareTicker ?? raw.toUpperCase();
};
/** Per-token totals - a mixed batch of refunds is never summed into one "USDC" figure. */
const tokenTotals = (items: RefundItem[]) => {
  const byToken = new Map<string, { decimals: number; units: bigint }>();
  for (const i of items) {
    const symbol = itemSymbol(i);
    const entry = byToken.get(symbol) ?? { decimals: i.decimals ?? 6, units: 0n };
    entry.units += BigInt(i.units);
    byToken.set(symbol, entry);
  }
  return [...byToken.entries()].map(([symbol, v]) => ({ symbol, ...v }));
};
const totalsText = (items: RefundItem[]) =>
  tokenTotals(items)
    .map((t) => `${fmtTokenUnits(t.units, t.decimals)} ${t.symbol}`)
    .join(" + ");

function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
      <span className="text-[12px] font-medium text-muted-foreground shrink-0">{label}</span>
      <div className="flex items-center gap-1.5 min-w-0 text-[12.5px] font-semibold text-foreground">{children}</div>
    </div>
  );
}

function DetailLinkHashRow({
  label,
  hash,
  copyKey,
  copiedKey,
  onCopy,
}: {
  label: string;
  hash: string;
  copyKey: string;
  copiedKey: string | null;
  onCopy: (key: string, value: string, label: string) => void;
}) {
  const [refundMode] = useNetworkMode();
  const homeChain = primaryChainIdForMode(refundMode);
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-muted-foreground">{label}</span>
      <div className="flex items-center gap-1.5 font-sans fazer-num text-foreground font-medium">
        <span className="truncate">{shortHash(hash)}</span>
        <button
          type="button"
          onClick={() => onCopy(copyKey, hash, label)}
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
          href={txUrl(hash, homeChain, refundMode)}
          target="_blank"
          rel="noreferrer"
          title={`View on ${explorerName(homeChain)}`}
          aria-label={`View on ${explorerName(homeChain)}`}
          className="hover:text-foreground/80 transition-colors p-0.5 rounded text-muted-foreground hover:text-foreground shrink-0"
        >
          <ArrowUpRight className="size-3.5" aria-hidden="true" />
        </a>
      </div>
    </div>
  );
}

/* ---------------- Claim wizard (Fazer_Wizard bottom sheet) ---------------- */

type ItemState = "queued" | "run" | "pending" | "fail" | "settled";

interface ClaimFlow {
  items: RefundItem[];
}

/**
 * The shared claim-flow body: Review → live per-item execution → verified receipt.
 * The page variant renders it inside a Fazer_Wizard DrawerPortal; the wizard variant
 * renders it inline inside the host drawer's content area (no nested modal).
 */
function ClaimFlowSteps({
  flow,
  onClose,
  onFinished,
  onRefresh,
}: {
  flow: ClaimFlow;
  onClose: () => void;
  onFinished: () => void;
  onRefresh: () => Promise<RefundItem[]>;
}) {
  const [refundMode] = useNetworkMode();
  const homeChain = primaryChainIdForMode(refundMode);
  const [step, setStep] = useState<"review" | "run" | "done">("review");
  const [state, setState] = useState<Record<string, ItemState>>({});
  const [tx, setTx] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failedRetry, setFailedRetry] = useState(false);

  const totals = tokenTotals(flow.items);
  const settledItems = flow.items.filter((i) => state[i.id] === "settled");
  const pendingItems = flow.items.filter((i) => state[i.id] === "pending");
  const okCount = settledItems.length;

  const runItem = async (item: RefundItem): Promise<void> => {
    setState((s) => ({ ...s, [item.id]: "run" }));
    try {
      const res = await apiRequest(`/api/refunds/claim`, paymentResponse, {
        method: "POST",
        body: JSON.stringify({ paymentId: item.id }),
      });
      const p = res.payment;
      const settled = p.status === "refunded";
      if (settled && "refundTxHash" in p && typeof p.refundTxHash === "string") {
        setTx((t) => ({ ...t, [item.id]: p.refundTxHash as string }));
      }
      setState((s) => ({ ...s, [item.id]: settled ? "settled" : "pending" }));
      if (!settled) {
        setErrors((e) => ({ ...e, [item.id]: "Refund submitted - awaiting on-chain confirmation" }));
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Refund failed";
      if (/refunded/i.test(msg)) setState((s) => ({ ...s, [item.id]: "settled" }));
      else {
        setState((s) => ({ ...s, [item.id]: "fail" }));
        setErrors((e) => ({ ...e, [item.id]: msg }));
      }
    }
  };

  const runAll = async () => {
    setStep("run");
    const queue = flow.items.filter((i) => state[i.id] !== "settled");
    for (const item of queue) {
      if (state[item.id] == null) setState((s) => ({ ...s, [item.id]: "queued" }));
      await runItem(item);
    }
    const refunded = await onRefresh();
    const byId = new Map(refunded.map((r) => [r.id, r]));
    const nextTx: Record<string, string> = {};
    const healed: string[] = [];
    for (const item of flow.items) {
      const row = byId.get(item.id);
      if (row?.refundTxHash) nextTx[item.id] = row.refundTxHash;
      if (row) healed.push(item.id);
    }
    setTx((t) => ({ ...t, ...nextTx }));
    setState((s) => {
      const next = { ...s };
      for (const id of healed) if (next[id] === "pending") next[id] = "settled";
      return next;
    });
    setStep("done");
    onFinished();
  };

  const running =
    step === "run" &&
    flow.items.some((i) => state[i.id] === "run" || state[i.id] === "queued" || state[i.id] == null);

  return (
    <>
    <div className="flex-1 min-h-0 overflow-y-auto thin-scrollbar p-5 sm:p-6">
    <AnimatePresence mode="wait" initial={false}>
            {step === "review" ? (
              <motion.div
                key="review"
                initial={{ opacity: 0, x: -24 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -24 }}
                transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
                className="space-y-4"
              >
                <div className="rounded-[22px] bg-card border border-border/80 shadow-xs p-4 flex items-center gap-3">
                  {totals.length === 1 ? (
                    <AssetTokenIcon symbol={totals[0]!.symbol} size={34} className="shadow-sm" />
                  ) : (
                    <AssetLogoStack tokens={totals.map((t) => t.symbol)} />
                  )}
                  <div className="min-w-0">
                    {totals.map((t) => (
                      <div key={t.symbol} className="text-[22px] font-bold tracking-tight text-foreground fazer-num leading-none">
                        {fmtTokenUnits(t.units, t.decimals)} {t.symbol}
                      </div>
                    ))}
                    <div className="text-[12px] font-medium text-muted-foreground mt-1">
                      {flow.items.length} expired {flow.items.length === 1 ? "payment" : "payments"} returning to your wallet
                    </div>
                  </div>
                </div>

                <div className="rounded-[22px] border border-border bg-background/60 dark:bg-white/[0.03] fazer-divide overflow-hidden">
                  {flow.items.map((item) => (
                    <div key={item.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                      <div className="flex items-center gap-2 min-w-0">
                        <Image
                          src={PLATFORM_ICON[item.recipientPlatform] ?? "/brand/x.svg"}
                          alt={item.recipientPlatform}
                          width={16}
                          height={16}
                          className="rounded-full shrink-0"
                          style={{ width: 16, height: 16 }}
                        />
                        <span className="text-[13px] font-semibold text-foreground truncate">@{item.recipientHandle}</span>
                      </div>
                      <span className="text-[13px] font-bold fazer-num text-foreground shrink-0">
                        {fmtItemAmount(item)} {itemSymbol(item)}
                      </span>
                    </div>
                  ))}
                </div>

                <div className="rounded-[22px] border border-border bg-background/60 dark:bg-white/[0.03] fazer-divide overflow-hidden">
                  <DetailRow label="Destination">
                    <span className="truncate">
                      Fazer Wallet
                      {shortAddr(flow.items[0]?.senderAddress ?? null)
                        ? ` · ${shortAddr(flow.items[0]!.senderAddress)}`
                        : ""}
                    </span>
                  </DetailRow>
                  <DetailRow label="Network">
                    <Image src={refundMode === "mainnet" ? "/brand/base.svg" : "/brand/arc.svg"} alt={refundMode === "mainnet" ? "Base" : "Arc"} width={14} height={14} className="rounded-full" style={{ width: 14, height: 14 }} />
                    <span>{refundMode === "mainnet" ? "Base" : "Arc Testnet"}</span>
                  </DetailRow>
                  <DetailRow label="Network fee">
                    <span>Covered by Fazer relayer</span>
                  </DetailRow>
                </div>

              </motion.div>
            ) : (
              <motion.div
                key="run-done"
                initial={{ opacity: 0, x: 24 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: 24 }}
                transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
                className="space-y-4"
              >
                <div className="rounded-[22px] bg-card border border-border/80 shadow-xs p-4">
                  <div className="text-[16px] font-bold tracking-tight text-foreground">
                    {step === "run"
                      ? running
                        ? `Refunding ${Math.min(okCount + 1, flow.items.length)} of ${flow.items.length}…`
                        : "Finishing up…"
                      : settledItems.length === flow.items.length
                        ? `${totalsText(settledItems)} returned to your wallet`
                        : settledItems.length > 0
                          ? `${totalsText(settledItems)} returned - ${flow.items.length - settledItems.length} still pending`
                          : pendingItems.length > 0
                            ? "Refund submitted - awaiting confirmation"
                            : "Refund could not be completed"}
                  </div>
                  <div className="text-[12.5px] font-medium text-muted-foreground mt-1">
                    {step === "run"
                      ? "Each payment refunds to your Fazer wallet - gas covered by the Fazer relayer."
                      : settledItems.length === flow.items.length
                        ? "Every payment was refunded and verified."
                        : "Pending or failed refunds can be retried below."}
                  </div>
                </div>

                <div className="rounded-[22px] border border-border bg-background/60 dark:bg-white/[0.03] fazer-divide overflow-hidden">
                  {flow.items.map((item) => {
                    const st = state[item.id] ?? "queued";
                    const txHash = tx[item.id];
                    return (
                      <div key={item.id} className="px-3.5 py-2.5">
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2 min-w-0">
                            <Image
                              src={PLATFORM_ICON[item.recipientPlatform] ?? "/brand/x.svg"}
                              alt={item.recipientPlatform}
                              width={16}
                              height={16}
                              className="rounded-full shrink-0"
                              style={{ width: 16, height: 16 }}
                            />
                            <span className="text-[13px] font-semibold text-foreground truncate">@{item.recipientHandle}</span>
                            <span className="text-[12px] font-medium fazer-num text-muted-foreground shrink-0">
                              {fmtItemAmount(item)} {itemSymbol(item)}
                            </span>
                          </div>
                          <div className="shrink-0 flex items-center">
                            {st === "queued" && <Clock3 className="size-4 text-muted-foreground/50" />}
                            {st === "pending" && <Clock3 className="size-4 text-amber-600 dark:text-amber-400" />}
                            {st === "run" && (
                              <span className="size-4 rounded-full border-2 border-muted-foreground/30 border-t-foreground animate-spin" />
                            )}
                            {st === "settled" && (
                              <span className="size-[18px] rounded-full bg-success text-white flex items-center justify-center">
                                <Check className="size-3 stroke-[3.2]" />
                              </span>
                            )}
                            {st === "fail" && <AlertCircle className="size-4 text-destructive" />}
                          </div>
                        </div>
                        {(st === "fail" || st === "pending") && errors[item.id] ? (
                          <div className="mt-1.5 flex items-center justify-between gap-2">
                            <p className={cn("text-[12.5px] font-medium min-w-0", st === "fail" ? "text-destructive" : "text-muted-foreground")}>
                              {errors[item.id]}
                            </p>
                            <button
                              type="button"
                              disabled={failedRetry}
                              onClick={async () => {
                                setFailedRetry(true);
                                await runItem(item);
                                setFailedRetry(false);
                              }}
                              className="shrink-0 h-7 px-3 rounded-full text-[12px] font-semibold bg-white text-neutral-900 border border-black/10 dark:bg-[#12151c] dark:text-white dark:border-white/15 cursor-pointer"
                            >
                              Try again
                            </button>
                          </div>
                        ) : null}
                        {st === "settled" && txHash ? (
                          <a
                            href={txUrl(txHash, homeChain, refundMode)}
                            target="_blank"
                            rel="noreferrer"
                            className="mt-1 inline-flex items-center gap-1 text-[12px] font-semibold text-[#0066ff] dark:text-[#4d94ff] hover:underline"
                          >
                            Refund tx {shortHash(txHash)} ↗
                          </a>
                        ) : null}
                      </div>
                    );
                  })}
                </div>

              </motion.div>
            )}
    </AnimatePresence>
    </div>
    {step === "review" || step === "done" ? (
    <WizardFooter className="px-5 sm:px-6">
      {step === "review" ? (
        <div className="grid grid-cols-2 gap-2.5 w-full">
          <button
            type="button"
            onClick={onClose}
            className="h-10 rounded-full bg-white text-neutral-900 border border-black/10 shadow-[0_2px_8px_rgba(0,0,0,0.06),inset_0_1px_0_rgba(255,255,255,0.95)] hover:bg-neutral-50 dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:shadow-[0_2px_8px_rgba(0,0,0,0.4)] dark:hover:bg-[#1a1e27] text-[14px] font-semibold transition-all cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={runAll}
            className="h-10 rounded-full bg-theme-btn text-white text-[14px] font-semibold shadow-none! transition-all cursor-pointer"
          >
            Claim {totalsText(flow.items)}
          </button>
        </div>
      ) : step === "done" ? (
        <button
          type="button"
          onClick={onClose}
          className="w-full h-10 rounded-full bg-theme-btn text-white text-[14px] font-semibold shadow-none! transition-all cursor-pointer"
        >
          Done
        </button>
      ) : null}
    </WizardFooter>
    ) : null}
    </>
  );
}

/**
 * Fazer_Wizard bottom-sheet shell around {@link ClaimFlowSteps} - used on the
 * full-screen /refunds page. The wizard variant renders the steps inline.
 */
function DrawerClaimWizard({
  flow,
  onClose,
  onFinished,
  onRefresh,
}: {
  flow: ClaimFlow;
  onClose: () => void;
  onFinished: () => void;
  onRefresh: () => Promise<RefundItem[]>;
}) {
  return (
    <DrawerPortal isOpen onClose={onClose} zIndex="z-[110]">
      <motion.div
        role="dialog"
        aria-modal="true"
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{
          y: { duration: 0.22, ease: [0.16, 1, 0.3, 1] },
        }}
        className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col max-h-[85dvh] sm:max-h-[90dvh] transform-gpu"
      >
        <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />

        <div className="relative flex items-center justify-between px-5 sm:px-6 pt-3.5 pb-3 border-b border-border/40 shrink-0">
          <div className="size-8 shrink-0" aria-hidden />
          <h2 className="text-[17px] sm:text-[18px] font-bold tracking-tight text-foreground text-center">
            Claim Refund
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
            aria-label="Close"
          >
            <X className="size-4" />
          </button>
        </div>

        <ClaimFlowSteps flow={flow} onClose={onClose} onFinished={onFinished} onRefresh={onRefresh} />
      </motion.div>
    </DrawerPortal>
  );
}

/* ---------------- Stacked card row & FAZER_WIZARD details sheet ---------------- */

function RefundRow({
  item,
  bucket,
  now,
  index,
  onSelect,
  onClaim,
}: {
  item: RefundItem;
  bucket: "ready" | "waiting" | "refunded";
  now: number;
  index: number;
  onSelect: () => void;
  onClaim: () => void;
}) {
  const formattedAmount = fmtItemAmount(item);
  const symbol = itemSymbol(item);
  const countdown = item.expiresAt ? timeLeft(item.expiresAt, now) : null;

  const subtitle =
    bucket === "ready"
      ? "Ready to claim"
      : bucket === "waiting"
        ? countdown
          ? `Waiting · ${countdown} left`
          : "Waiting"
        : item.refundedAt
          ? `Refunded · ${formatShortDate(item.refundedAt)}`
          : "Refunded";

  return (
    <li className={cn(STACKED_CARD_CLASS, index > 0 && STACKED_CARD_OVERLAP)}>
      {/* Clean 2-line collapsed row matching /activity: tapping opens the Refund details sheet. */}
      <div className="flex w-full items-center gap-2 px-[18px] py-4 sm:px-5 sm:py-[18px] select-none">
        <button
          type="button"
          onClick={onSelect}
          className="flex flex-1 min-w-0 items-center justify-between gap-2.5 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring cursor-pointer"
        >
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <PlatformAvatar platform={item.recipientPlatform} size={34} />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="min-w-0 truncate text-[13.5px] sm:text-[14px] font-semibold tracking-tight text-foreground leading-tight">
                  @{item.recipientHandle}
                </span>
              </div>
              <p className="mt-0.5 truncate fazer-meta leading-tight">{subtitle}</p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {bucket === "refunded" ? (
              <span className="text-[13.5px] sm:text-[14px] font-bold tracking-tight whitespace-nowrap fazer-num text-success">
                +{formattedAmount}{" "}
                <span className="text-[11.5px] font-semibold text-muted-foreground">{symbol}</span>
              </span>
            ) : bucket === "waiting" ? (
              <span className="inline-flex items-center gap-1 text-[13.5px] sm:text-[14px] font-bold tracking-tight whitespace-nowrap fazer-num text-foreground">
                <Clock3 className="size-3.5 text-muted-foreground shrink-0" aria-hidden="true" />
                <span>{formattedAmount}</span>
                <span className="text-[11.5px] font-semibold text-muted-foreground">{symbol}</span>
              </span>
            ) : (
              <span className="text-[13.5px] sm:text-[14px] font-bold tracking-tight whitespace-nowrap fazer-num text-foreground">
                {formattedAmount}{" "}
                <span className="text-[11.5px] font-semibold text-muted-foreground">{symbol}</span>
              </span>
            )}
          </div>
        </button>

        {bucket === "ready" ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onClaim();
            }}
            className="shrink-0 h-7 px-3 rounded-full bg-theme-btn text-white text-[11.5px] font-bold shadow-none! active:scale-[0.97] transition-all cursor-pointer whitespace-nowrap"
          >
            Claim
          </button>
        ) : null}
      </div>
    </li>
  );
}

function RefundDetailsSheet({
  item,
  now,
  onClose,
  onClaim,
}: {
  item: RefundPageItem | null;
  now: number;
  onClose: () => void;
  onClaim: (item: RefundPageItem) => void;
}) {
  const [refundMode] = useNetworkMode();
  const homeChain = primaryChainIdForMode(refundMode);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  // Keep the last selected item mounted while the sheet animates out.
  const [lastItem, setLastItem] = useState<RefundPageItem | null>(item);
  if (item && item !== lastItem) setLastItem(item);
  const shown = item ?? lastItem;
  if (!shown) return null;

  const bucket = shown.bucket;
  const net = chainInfo(homeChain, refundMode);
  const formattedAmount = fmtItemAmount(shown);
  const symbol = itemSymbol(shown);
  const countdown = shown.expiresAt ? timeLeft(shown.expiresAt, now) : null;
  const statusText =
    bucket === "ready"
      ? "Ready to claim"
      : bucket === "waiting"
        ? countdown
          ? `Waiting · ${countdown} left`
          : "Waiting"
        : "Refunded";
  const primaryTxHash = bucket === "refunded" ? shown.refundTxHash ?? shown.depositTxHash : shown.depositTxHash;
  const codeDisplay = shown.claimCode ? `#${shown.claimCode}` : shown.depositId ? `Payment #${shown.depositId}` : null;
  const codeCopyValue = shown.claimCode ? `#${shown.claimCode}` : shown.depositId ?? null;
  const codeLabel = shown.claimCode ? "Code" : "Payment";

  const handleCopy = (key: string, value: string, label: string) => {
    void navigator.clipboard?.writeText(value);
    setCopiedKey(key);
    toast.success(`${label} copied`);
    setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev));
    }, 2000);
  };

  const hasFooterAction =
    bucket === "ready" ||
    (bucket === "waiting" && Boolean(shown.claimUrl)) ||
    (bucket === "refunded" && Boolean(primaryTxHash));

  return (
    <DrawerPortal isOpen={item !== null} onClose={onClose} zIndex="z-[110]">
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label="Refund details"
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
        className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col max-h-[85dvh] sm:max-h-[90dvh] transform-gpu"
      >
        <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />

        <div className="relative flex items-center justify-between px-5 sm:px-6 pt-3.5 pb-3 border-b border-border/40 shrink-0">
          <span className="size-8 shrink-0" aria-hidden="true" />
          <h2 className="text-[17px] sm:text-[18px] font-bold tracking-tight text-foreground text-center px-2">
            Refund details
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
            aria-label="Close"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto thin-scrollbar px-5 sm:px-6 pt-5 pb-6 space-y-5">
          {/* Hero: recipient, signed amount, and current status */}
          <div className="flex flex-col items-center text-center">
            <PlatformAvatar platform={shown.recipientPlatform} size={52} />
            <span className="mt-2.5 text-[15px] font-bold tracking-tight text-foreground">
              @{shown.recipientHandle}
            </span>
            <span
              className={cn(
                "mt-1 text-[26px] font-bold tracking-tight fazer-num",
                bucket === "refunded" ? "text-success" : "text-foreground",
              )}
            >
              {bucket === "refunded" ? "+" : ""}
              {formattedAmount}{" "}
              <span className="text-[15px] font-semibold text-muted-foreground">{symbol}</span>
            </span>
            <span className="mt-1.5 text-[12.5px] font-medium text-muted-foreground">{statusText}</span>
          </div>

          <div className="rounded-[22px] bg-muted/40 dark:bg-muted/20 border border-border/60 px-4 py-3 space-y-2.5 text-[12.5px] sm:text-[13px]">
            <div className="flex items-center justify-between gap-3">
              <span className="text-muted-foreground">Status</span>
              <span className="font-semibold text-foreground flex items-center gap-1">
                {bucket === "refunded" ? (
                  <span className="text-success inline-flex items-center gap-1">
                    <Check className="size-3.5 stroke-[2.5]" /> Refunded
                  </span>
                ) : (
                  <span>{statusText}</span>
                )}
              </span>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="text-muted-foreground shrink-0">To</span>
              <div className="flex items-center gap-2 min-w-0">
                <button
                  type="button"
                  onClick={() => handleCopy(`who-${shown.id}`, shown.recipientHandle, "Recipient")}
                  className="inline-flex items-center gap-1.5 min-w-0 font-semibold text-foreground hover:opacity-80 cursor-pointer"
                >
                  <span className="min-w-0 truncate">@{shown.recipientHandle}</span>
                  {copiedKey === `who-${shown.id}` ? (
                    <Check className="size-3.5 shrink-0 text-success" />
                  ) : (
                    <Copy className="size-3.5 shrink-0 text-muted-foreground" />
                  )}
                </button>
                {shown.fazerUsername ? (
                  <Link
                    href={`/send?fazer=${encodeURIComponent(shown.fazerUsername)}`}
                    className="shrink-0 text-[11.5px] font-semibold text-[#0066ff] dark:text-[#4d94ff] hover:underline"
                  >
                    Fazer Profile
                  </Link>
                ) : null}
              </div>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="text-muted-foreground">Network</span>
              <div className="flex items-center gap-1.5 font-medium text-foreground">
                <Image src={net.icon} alt="" width={16} height={16} className="size-4 shrink-0 object-contain" />
                <span>{net.name}</span>
              </div>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="text-muted-foreground">Sent</span>
              <span className="font-medium text-foreground fazer-num">{formatDateTime(shown.sentAt)}</span>
            </div>

            {bucket === "refunded" && shown.refundedAt ? (
              <div className="flex items-center justify-between gap-3">
                <span className="text-muted-foreground">Refunded At</span>
                <span className="font-medium text-foreground fazer-num">{formatDateTime(shown.refundedAt)}</span>
              </div>
            ) : shown.expiresAt ? (
              <div className="flex items-center justify-between gap-3">
                <span className="text-muted-foreground">Refundable At</span>
                <span className="font-medium text-foreground fazer-num">{formatDateTime(shown.expiresAt)}</span>
              </div>
            ) : null}

            {primaryTxHash ? (
              <DetailLinkHashRow
                label="Transaction Hash"
                hash={primaryTxHash}
                copyKey={`tx-${shown.id}`}
                copiedKey={copiedKey}
                onCopy={handleCopy}
              />
            ) : (
              <div className="flex items-center justify-between gap-3">
                <span className="text-muted-foreground">Transaction Hash</span>
                <span className="text-muted-foreground">Pending on-chain</span>
              </div>
            )}

            {bucket === "refunded" && shown.refundTxHash && shown.depositTxHash && shown.refundTxHash !== shown.depositTxHash ? (
              <DetailLinkHashRow
                label="Payment Tx Hash"
                hash={shown.depositTxHash}
                copyKey={`dep-tx-${shown.id}`}
                copiedKey={copiedKey}
                onCopy={handleCopy}
              />
            ) : null}

            {codeDisplay && codeCopyValue ? (
              <div className="flex items-center justify-between gap-3">
                <span className="text-muted-foreground">{codeLabel}</span>
                <button
                  type="button"
                  onClick={() => handleCopy(`code-${shown.id}`, codeCopyValue, codeLabel)}
                  className="inline-flex items-center gap-1.5 fazer-mono font-semibold text-foreground hover:opacity-80 cursor-pointer"
                >
                  <span>{codeDisplay}</span>
                  {copiedKey === `code-${shown.id}` ? (
                    <Check className="size-3.5 text-success" />
                  ) : (
                    <Copy className="size-3.5 text-muted-foreground" />
                  )}
                </button>
              </div>
            ) : null}
          </div>
        </div>

        {hasFooterAction ? (
          <WizardFooter className="px-5 sm:px-6">
            {bucket === "ready" ? (
              <button
                type="button"
                onClick={() => onClaim(shown)}
                className="w-full h-11 rounded-full bg-theme-btn text-white text-[14px] font-semibold shadow-none! active:scale-[0.98] transition-all cursor-pointer whitespace-nowrap"
              >
                Claim {formattedAmount} {symbol}
              </button>
            ) : bucket === "waiting" && shown.claimUrl ? (
              <button
                type="button"
                onClick={() => handleCopy(`cta-${shown.id}`, shown.claimUrl!, "Claim link")}
                className="w-full h-11 rounded-full bg-theme-btn text-white text-[14px] font-semibold inline-flex items-center justify-center gap-2 hover:opacity-95 active:scale-[0.98] transition-all cursor-pointer whitespace-nowrap"
              >
                {copiedKey === `cta-${shown.id}` ? (
                  <>
                    <Check className="size-4" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="size-4" />
                    <span>Copy Claim Link</span>
                  </>
                )}
              </button>
            ) : primaryTxHash ? (
              <a
                href={txUrl(primaryTxHash, homeChain, refundMode)}
                target="_blank"
                rel="noreferrer"
                className="w-full h-11 rounded-full bg-white text-neutral-900 border border-black/10 shadow-[0_2px_8px_rgba(0,0,0,0.06),inset_0_1px_0_rgba(255,255,255,0.95)] hover:bg-neutral-50 dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:shadow-[0_2px_8px_rgba(0,0,0,0.4)] dark:hover:bg-[#1a1e27] text-[14px] font-semibold inline-flex items-center justify-center gap-1.5 transition-all whitespace-nowrap"
              >
                <span>View Transaction</span>
                <ArrowUpRight className="size-4" aria-hidden="true" />
              </a>
            ) : null}
          </WizardFooter>
        ) : null}
      </motion.div>
    </DrawerPortal>
  );
}

/* ---------------- Skeleton & Main View ---------------- */

export function RefundsSkeleton() {
  return (
    <div aria-busy="true" className="space-y-3">
      <div className="flex flex-col gap-2.5">
        <div className="rounded-[22px] bg-gradient-to-b from-card to-muted/30 border border-border/80 p-3.5 sm:p-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Skeleton className="size-[30px] rounded-full bg-muted" />
            <Skeleton className="h-6 w-28 rounded-full bg-muted" />
          </div>
          <Skeleton className="h-9 w-24 rounded-full bg-muted" />
        </div>
        <div className="rounded-[22px] bg-gradient-to-b from-card to-muted/20 border border-border/80 p-3.5 sm:p-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Skeleton className="size-[30px] rounded-full bg-muted" />
            <Skeleton className="h-6 w-28 rounded-full bg-muted" />
          </div>
          <Skeleton className="size-8 rounded-full bg-muted" />
        </div>
      </div>
      <div className="flex items-center gap-1.5">
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} className="h-7 w-20 rounded-full bg-muted" />
        ))}
      </div>
      <ul className="flex flex-col">
        {Array.from({ length: 5 }, (_, i) => (
          <RowSkeleton key={i} index={i} />
        ))}
      </ul>
    </div>
  );
}

/**
 * Shared Refunds UI - filter pills, Claim All bar, and /activity-style
 * expandable accordion rows. `variant="page"` renders on the full-screen
 * /refunds route (claim flow in a Fazer_Wizard bottom sheet); `variant="wizard"`
 * renders inside a host drawer where the claim flow replaces the list inline.
 */
export function RefundsContent({ variant = "page" }: { variant?: "page" | "wizard" }) {
  const [summaryMode] = useNetworkMode();
  const inDrawer = variant === "wizard";
  const [requestedStatus, setRequestedStatus] = useState<FilterKey | null>(null); // null → server "auto"
  const [appliedStatus, setAppliedStatus] = useState<FilterKey>("all");
  const [items, setItems] = useState<RefundPageItem[]>([]);
  const [readyItems, setReadyItems] = useState<RefundItem[]>([]);
  const [summary, setSummary] = useState<RefundsResponse["summary"] | null>(null);
  const [pagination, setPagination] = useState({ hasMore: false, nextOffset: 0 });
  const [phase, setPhase] = useState<LoadPhase>("initial");
  const [loadError, setLoadError] = useState<unknown>(null);
  const [selectedItem, setSelectedItem] = useState<RefundPageItem | null>(null);
  const [flow, setFlow] = useState<ClaimFlow | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [searchOpen, setSearchOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [platforms, setPlatforms] = useState<Platform[]>([]);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const requestSeq = useRef(0);
  const loadedOnce = useRef(false);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  // 300ms debounce on the inline search box - a new query restarts pagination at 0.
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(query.trim()), 300);
    return () => clearTimeout(t);
  }, [query]);

  const fetchPage = useCallback(
    async (offset: number, mode: "initial" | "replace" | "append") => {
      const seq = ++requestSeq.current;
      setPhase(mode);
      if (mode !== "append") setSelectedItem(null);
      try {
        const params = new URLSearchParams();
        params.set("status", requestedStatus ?? "auto");
        if (debouncedQ) params.set("q", debouncedQ);
        if (platforms.length) params.set("platforms", platforms.join(","));
        params.set("limit", String(PAGE_SIZE));
        params.set("offset", String(offset));
        const res = await apiRequest(`/api/refunds?${params.toString()}`, refundsResponse);
        if (seq !== requestSeq.current) return;
        loadedOnce.current = true;
        setSummary(res.summary);
        setReadyItems(res.readyItems);
        setAppliedStatus(res.appliedStatus);
        setPagination(res.pagination);
        setItems((prev) => {
          if (mode !== "append") return res.items;
          const seen = new Set(prev.map((i) => i.id));
          const merged = [...prev];
          for (const item of res.items) if (!seen.has(item.id)) merged.push(item);
          return merged;
        });
        setPhase("ready");
      } catch (err) {
        if (seq !== requestSeq.current) return;
        setLoadError(err);
        setPhase("failed");
      }
    },
    [requestedStatus, debouncedQ, platforms],
  );

  // First load + every status/search/platform change restarts at offset 0.
  // Deferred to a timer so the loading-phase state updates outside the effect body.
  useEffect(() => {
    const t = setTimeout(() => {
      void fetchPage(0, loadedOnce.current ? "replace" : "initial");
    }, 0);
    return () => clearTimeout(t);
  }, [fetchPage]);

  // 10-by-10 infinite scroll - the sentinel works inside the wizard's scrollable
  // drawer and the full-screen page alike (root=null observes viewport clipping).
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !pagination.hasMore || phase !== "ready") return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) void fetchPage(pagination.nextOffset, "append");
      },
      { rootMargin: "160px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [pagination.hasMore, pagination.nextOffset, phase, fetchPage]);

  const reload = useCallback(() => fetchPage(0, "replace"), [fetchPage]);

  const refreshRefunded = async () => {
    const res = await apiRequest("/api/refunds?status=refunded&limit=20", refundsResponse);
    void reload();
    return res.items;
  };

  if (phase === "initial") return <RefundsSkeleton />;

  if (phase === "failed" && !summary) {
    return (
      <div role="alert" className="rounded-2xl bg-muted/70 p-4">
        <p className="font-semibold tracking-[-0.01em]">Couldn&apos;t load your refunds</p>
        <p className="mt-1 text-sm text-pretty text-muted-foreground">
          {errorMessage(loadError, "Fazer couldn't load your refunds just now. Try again in a moment.")}
        </p>
        <Button variant="secondary" size="sm" className="mt-3" onClick={() => void fetchPage(0, "replace")}>
          <RotateCw aria-hidden="true" />
          Try again
        </Button>
      </div>
    );
  }

  const activeFilter: FilterKey = requestedStatus ?? appliedStatus;
  const totalCount = summary?.allCount ?? 0;
  const hasReady = (summary?.readyCount ?? 0) > 0;
  const filtering = debouncedQ !== "" || platforms.length > 0;

  const tabs: Array<{ key: FilterKey; label: string; count: number }> = [
    { key: "all", label: "All", count: totalCount },
    { key: "ready", label: "Ready", count: summary?.readyCount ?? 0 },
    { key: "waiting", label: "Waiting", count: summary?.waitingCount ?? 0 },
    { key: "refunded", label: "Refunded", count: summary?.refundedCount ?? 0 },
  ];

  const togglePlatform = (p: Platform) =>
    setPlatforms((prev) => (prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]));

  return (
    <div className={cn("space-y-3", inDrawer && "pb-2")}>
      {inDrawer && flow ? (
        /* Wizard variant: claim steps replace the list inline - no nested modal */
        <ClaimFlowSteps
          flow={flow}
          onClose={() => {
            setFlow(null);
            void reload();
          }}
          onFinished={() => { if (typeof window !== "undefined" && summaryMode === "mainnet") window.dispatchEvent(new Event(TOKENIZED_STOCKS_CHANGED_EVENT)); void reload(); }}
          onRefresh={refreshRefunded}
        />
      ) : (
      <>
      {/* Top 2 summary boxes - cloned from /claim's 2-box USDC summary pattern */}
      <div className="flex flex-col gap-2 sm:gap-2.5">
        {/* Card 1: Ready to claim */}
        <div className="rounded-[22px] bg-gradient-to-b from-card to-muted/30 border border-border/80 shadow-xs overflow-hidden">
          <div className="p-3 sm:p-3.5 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
              {summaryMode === "mainnet" ? (
                <>
              <AssetLogoStack tokens={readyItems.map((i) => (i.token ?? "USDC").toUpperCase())} />
              <span className="text-[12px] font-semibold text-muted-foreground truncate">
                {(summary?.readyCount ?? 0) === 0 ? "Nothing ready to claim" : `${summary?.readyCount ?? readyItems.length} ready to claim`}
              </span>
                </>
              ) : (
                <>
              <Image
                src="/brand/usdc-token.svg"
                alt="USDC"
                width={26}
                height={26}
                className="rounded-full shrink-0 select-none shadow-sm"
                style={{ width: 26, height: 26 }}
              />
              <div className="flex items-baseline gap-1.5 min-w-0">
                <span className="text-[19px] sm:text-[22px] font-bold text-foreground tracking-tight fazer-num leading-none shrink-0">
                  {summary?.readyTotalUsdc ?? "0.00"}
                </span>
                <span className="text-[11px] sm:text-xs font-semibold text-muted-foreground shrink-0">USDC</span>
                <span className="text-[10.5px] font-medium text-muted-foreground truncate">Ready to claim</span>
              </div>
                </>
              )}
            </div>

            <button
              type="button"
              disabled={!hasReady}
              onClick={() => hasReady && setFlow({ items: readyItems })}
              className={cn(
                "relative rounded-full px-3.5 sm:px-4 h-8 sm:h-9 text-[12px] sm:text-[13px] font-semibold shrink-0 transition-all flex items-center gap-1.5 shadow-none! [box-shadow:none]!",
                hasReady
                  ? "bg-theme-btn text-white hover:opacity-95 active:scale-[0.97] cursor-pointer"
                  : "bg-muted text-muted-foreground/60 cursor-not-allowed opacity-50",
              )}
            >
              Claim All
            </button>
          </div>
        </div>

        {/* Card 2: Waiting in escrow */}
        <div className="rounded-[22px] bg-gradient-to-b from-card to-muted/20 border border-border/80 shadow-xs overflow-hidden">
          <button
            type="button"
            onClick={() => {
              setRequestedStatus(activeFilter === "waiting" ? "all" : "waiting");
              setSelectedItem(null);
            }}
            aria-pressed={activeFilter === "waiting"}
            className="w-full p-3 sm:p-3.5 flex items-center justify-between gap-3 cursor-pointer select-none hover:bg-muted/20 transition-colors text-left"
          >
            <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
              {summaryMode === "mainnet" ? (
                <>
              <AssetLogoStack tokens={items.filter((i) => i.bucket === "waiting").map((i) => (i.token ?? "USDC").toUpperCase())} />
              <span className="text-[12px] font-semibold text-muted-foreground truncate">
                {(summary?.waitingCount ?? 0) === 0 ? "Nothing waiting" : `${summary?.waitingCount} waiting`}
              </span>
              <span
                title="Waiting"
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-muted/80 text-muted-foreground border border-border/50 text-[10.5px] font-medium shrink-0 min-w-0"
              >
                <Clock3 className="size-2.5 text-muted-foreground shrink-0" aria-hidden="true" />
                <span className="truncate">Waiting</span>
              </span>
                </>
              ) : (
                <>
              <Image
                src="/brand/usdc-token.svg"
                alt="USDC"
                width={26}
                height={26}
                className="rounded-full shrink-0 select-none shadow-sm opacity-90"
                style={{ width: 26, height: 26 }}
              />
              <div className="flex items-center gap-2 min-w-0">
                <div className="flex items-baseline gap-1.5 min-w-0">
                  <span className="text-[19px] sm:text-[22px] font-bold text-foreground tracking-tight fazer-num leading-none shrink-0">
                    {summary?.waitingTotalUsdc ?? "0.00"}
                  </span>
                  <span className="text-[11px] sm:text-xs font-semibold text-muted-foreground shrink-0">USDC</span>
                </div>
                <span
                  title="Waiting"
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-muted/80 text-muted-foreground border border-border/50 text-[10.5px] font-medium shrink-0 min-w-0"
                >
                  <Clock3 className="size-2.5 text-muted-foreground shrink-0" aria-hidden="true" />
                  <span className="truncate">Waiting</span>
                </span>
              </div>
                </>
              )}
            </div>

            <div className="size-7 rounded-full bg-muted/60 hover:bg-muted text-muted-foreground grid place-items-center transition-colors shrink-0">
              <ChevronDown
                className={cn(
                  "size-3.5 transition-transform duration-200",
                  activeFilter === "waiting" && "rotate-180 text-foreground",
                )}
                aria-hidden="true"
              />
            </div>
          </button>
        </div>
      </div>

      {/* Compact filter bar: status pills + inline search & platform filter icons */}
      <div className="flex items-center gap-1.5 pb-0.5">
        <div className="flex flex-1 min-w-0 items-center gap-1 overflow-x-auto no-scrollbar" role="tablist" aria-label="Filter refunds">
          {tabs.map((tab) => {
            const active = activeFilter === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setRequestedStatus(tab.key);
                  setSelectedItem(null);
                }}
                className={cn(
                  "inline-flex items-center gap-1 h-7 px-2.5 rounded-full text-[11.5px] font-semibold transition-all cursor-pointer shrink-0 border",
                  active
                    ? "bg-white text-neutral-900 border-black/10 shadow-[0_2px_8px_rgba(0,0,0,0.06),inset_0_1px_0_rgba(255,255,255,0.95)] dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:shadow-[0_2px_8px_rgba(0,0,0,0.4)]"
                    : "bg-muted/50 text-muted-foreground border-border/60 hover:bg-muted/80 hover:text-foreground dark:bg-white/[0.04] dark:border-white/[0.08] dark:hover:bg-white/[0.08]",
                )}
              >
                <span>{tab.label}</span>
                <span className={cn("fazer-num text-[10.5px]", active ? "text-muted-foreground" : "opacity-70")}>
                  ({tab.count})
                </span>
              </button>
            );
          })}
        </div>

        {/* Inline search toggle */}
        <button
          type="button"
          onClick={() => {
            setSearchOpen((prev) => {
              if (prev) setQuery("");
              return !prev;
            });
          }}
          aria-label={searchOpen ? "Close search" : "Search refunds"}
          aria-pressed={searchOpen}
          className={cn(
            "size-7 rounded-full border grid place-items-center transition-colors cursor-pointer shrink-0",
            searchOpen || debouncedQ
              ? "bg-white text-neutral-900 border-black/10 shadow-[0_2px_8px_rgba(0,0,0,0.06)] dark:bg-[#12151c] dark:text-white dark:border-white/15"
              : "bg-muted/50 text-muted-foreground border-border/60 hover:bg-muted/80 hover:text-foreground dark:bg-white/[0.04] dark:border-white/[0.08]",
          )}
        >
          <Search className="size-3.5" />
        </button>

        {/* Inline platform filter toggle with active count badge */}
        <button
          type="button"
          onClick={() => setFiltersOpen((prev) => !prev)}
          aria-label="Filter by platform"
          aria-pressed={filtersOpen}
          className={cn(
            "relative size-7 rounded-full border grid place-items-center transition-colors cursor-pointer shrink-0",
            filtersOpen || platforms.length > 0
              ? "bg-white text-neutral-900 border-black/10 shadow-[0_2px_8px_rgba(0,0,0,0.06)] dark:bg-[#12151c] dark:text-white dark:border-white/15"
              : "bg-muted/50 text-muted-foreground border-border/60 hover:bg-muted/80 hover:text-foreground dark:bg-white/[0.04] dark:border-white/[0.08]",
          )}
        >
          <SlidersHorizontal className="size-3.5" />
          {platforms.length > 0 && (
            <span className="absolute -top-1 -right-1 grid size-3.5 place-items-center rounded-full bg-theme-btn text-white text-[8.5px] font-bold fazer-num leading-none">
              {platforms.length}
            </span>
          )}
        </button>
      </div>

      {/* Inline search input - no popup */}
      <AnimatePresence initial={false}>
        {searchOpen ? (
          <motion.div
            key="search"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.18, ease: "easeInOut" }}
            className="overflow-hidden"
          >
            <div className="flex items-center gap-2 h-9 px-3.5 rounded-full bg-muted/40 border border-border/60 focus-within:border-input transition-colors">
              <Search className="size-3.5 text-muted-foreground shrink-0" aria-hidden="true" />
              <input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search handle, user ID, or code"
                aria-label="Search refunds"
                className="flex-1 min-w-0 bg-transparent text-[13px] text-foreground placeholder:text-muted-foreground/60 outline-none"
              />
              {query ? (
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  aria-label="Clear search"
                  className="size-5 rounded-full bg-muted text-muted-foreground hover:text-foreground grid place-items-center transition-colors cursor-pointer shrink-0"
                >
                  <X className="size-3" />
                </button>
              ) : null}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      {/* Inline multi-select platform strip - no popup */}
      <AnimatePresence initial={false}>
        {filtersOpen ? (
          <motion.div
            key="platforms"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.18, ease: "easeInOut" }}
            className="overflow-hidden"
          >
            <div className="flex items-center gap-1.5 flex-wrap">
              {PLATFORMS.map((p) => {
                const active = platforms.includes(p);
                return (
                  <button
                    key={p}
                    type="button"
                    onClick={() => togglePlatform(p)}
                    aria-pressed={active}
                    className={cn(
                      "inline-flex items-center gap-1.5 h-7 pl-1.5 pr-2.5 rounded-full border text-[11.5px] font-semibold transition-all cursor-pointer shrink-0",
                      active
                        ? "bg-white text-neutral-900 border-black/10 shadow-[0_2px_8px_rgba(0,0,0,0.06),inset_0_1px_0_rgba(255,255,255,0.95)] dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:shadow-[0_2px_8px_rgba(0,0,0,0.4)]"
                        : "bg-muted/50 text-muted-foreground border-border/60 hover:bg-muted/80 hover:text-foreground dark:bg-white/[0.04] dark:border-white/[0.08]",
                    )}
                  >
                    <Image
                      src={PLATFORM_ICON[p]}
                      alt=""
                      width={16}
                      height={16}
                      className="size-4 rounded-full object-cover shrink-0"
                    />
                    <span>{PLATFORM_NAMES[p]}</span>
                  </button>
                );
              })}
              {platforms.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setPlatforms([])}
                  className="inline-flex items-center h-7 px-2.5 rounded-full text-[11.5px] font-semibold text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                >
                  Clear
                </button>
              ) : null}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      {/* Overlapping stacked card deck with 10-by-10 infinite scroll */}
      {phase === "replace" ? (
        <ul className="flex flex-col" aria-busy="true">
          {Array.from({ length: 4 }, (_, i) => (
            <RowSkeleton key={i} index={i} />
          ))}
        </ul>
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center py-9 text-center">
          <span aria-hidden="true" className="relative grid size-14 place-items-center rounded-full border border-dashed border-input">
            <RotateCcw className="size-5 text-muted-foreground/60" />
          </span>
          <p className="mt-3.5 text-[14px] font-semibold tracking-[-0.01em] text-foreground">
            {totalCount === 0 && !filtering
              ? "No refunds yet"
              : filtering
                ? "No refunds match your filters"
                : activeFilter === "ready"
                  ? "No refunds ready to claim"
                  : activeFilter === "waiting"
                    ? "No waiting payments"
                    : "No refunded payments yet"}
          </p>
          <p className="mt-1 max-w-[34ch] text-[12.5px] text-pretty text-muted-foreground">
            {filtering
              ? "Try a different handle, code, or platform selection."
              : "Expired unclaimed payments and completed refunds show up here."}
          </p>
        </div>
      ) : (
        <>
          <ul className="flex flex-col">
            {items.map((item, idx) => (
              <RefundRow
                key={item.id}
                item={item}
                bucket={item.bucket}
                now={now}
                index={idx}
                onSelect={() => setSelectedItem(item)}
                onClaim={() => setFlow({ items: [item] })}
              />
            ))}
          </ul>
          {pagination.hasMore ? <div ref={sentinelRef} className="h-1" aria-hidden="true" /> : null}
          {phase === "append" ? (
            <ul className="flex flex-col pt-2" aria-busy="true">
              {Array.from({ length: 3 }, (_, i) => (
                <RowSkeleton key={i} index={i} />
              ))}
            </ul>
          ) : null}
        </>
      )}
      </>
      )}

      <RefundDetailsSheet
        item={selectedItem}
        now={now}
        onClose={() => setSelectedItem(null)}
        onClaim={(item) => {
          setSelectedItem(null);
          setFlow({ items: [item] });
        }}
      />

      {/* Fazer_Wizard claim confirmation (page variant only) */}
      {!inDrawer ? (
        <AnimatePresence>
          {flow ? (
            <DrawerClaimWizard
              key="refund-wizard"
              flow={flow}
              onClose={() => {
                setFlow(null);
                void reload();
              }}
              onFinished={() => void reload()}
              onRefresh={refreshRefunded}
            />
          ) : null}
        </AnimatePresence>
      ) : null}
    </div>
  );
}

/** One stacked-card skeleton matching the live row's exact metrics. */
function RowSkeleton({ index = 0 }: { index?: number }) {
  return (
    <li
      className={cn(
        "flex items-center justify-between gap-2.5 px-[18px] py-4 sm:px-5 sm:py-[18px]",
        STACKED_CARD_CLASS,
        index > 0 && STACKED_CARD_OVERLAP,
      )}
    >
      <div className="flex items-center gap-2.5">
        <Skeleton className="size-[34px] rounded-full bg-muted" />
        <div className="space-y-1.5">
          <Skeleton className="h-3.5 w-28 rounded-full bg-muted" />
          <Skeleton className="h-2.5 w-24 rounded-full bg-muted" />
        </div>
      </div>
      <Skeleton className="h-4 w-20 rounded-full bg-muted" />
    </li>
  );
}
