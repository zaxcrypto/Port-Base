"use client";

import { AnimatePresence, motion } from "motion/react";
import Image from "next/image";
import { AlertCircle, ArrowUpRight, Check, ChevronDown, ChevronUp, Copy, RotateCw, X } from "lucide-react";
import { useState } from "react";
import { AnimatedSuccessBadge } from "@/components/animated-success-badge";
import { DrawerPortal } from "@/components/drawer-shell";
import { WizardFooter } from "@/components/wizard-footer";
import { FazerMark } from "@/components/wordmark";
import {
  receiptCardMotion,
  receiptFooterMotion,
  receiptHeaderMotion,
  receiptRowSlideInMotion,
  receiptTickLiftMotion,
} from "@/lib/receipt-reveal";
import { useReducedMotion } from "@/lib/use-reduced-motion";
import { cn } from "@/lib/utils";

export interface FazerReceiptExpandedRow {
  label: string;
  value: React.ReactNode;
  copyValue?: string;
  mono?: boolean;
}

export interface FazerReceiptCardProps {
  title: string;
  subtitle?: React.ReactNode;
  status?: "confirmed" | "pending" | "failed";
  showHeader?: boolean;
  onClose?: () => void;
  network: { name: string; icon?: string };
  networkFee?: string;
  fazerFee?: string;
  txHash?: { hash?: string | null; explorerUrl?: string | null; pendingLabel?: string };
  expandedRows?: FazerReceiptExpandedRow[];
  claimLink?: { url: string; telegramShareUrl?: string | null };
  onDone?: () => void;
  doneLabel?: string;
  secondaryAction?: { label: string; onClick: () => void };
  /** When true the card does not render its action row; the host sheet renders
   * `FazerReceiptActions` inside a `WizardFooter` so it stays pinned to the
   * bottom of the sheet. */
  hideActions?: boolean;
  className?: string;
}

/** The receipt's bottom action row (secondary + Done). Sheets render this inside
 * `WizardFooter` so the actions pin to the sheet bottom; `FazerReceiptCard`
 * renders it inline by default for standalone reuse. */
export function FazerReceiptActions({
  onDone,
  doneLabel = "Done",
  secondaryAction,
  motionProps,
}: {
  onDone?: () => void;
  doneLabel?: string;
  secondaryAction?: { label: string; onClick: () => void };
  motionProps?: Record<string, unknown>;
}) {
  return (
    <motion.div
      {...(motionProps ?? {})}
      className="mt-4 flex items-center justify-center gap-2.5"
    >
      {secondaryAction ? (
        <button
          type="button"
          onClick={secondaryAction.onClick}
          className="h-10 cursor-pointer rounded-full bg-muted/80 px-5 sm:px-6 text-[13px] sm:text-[13.5px] font-semibold tracking-tight text-foreground transition-all hover:bg-muted active:scale-[0.98] whitespace-nowrap"
        >
          {secondaryAction.label}
        </button>
      ) : null}
      {onDone ? (
        <button
          type="button"
          onClick={onDone}
          className="h-10 cursor-pointer rounded-full border border-black/10 bg-white px-6 sm:px-8 text-[13px] sm:text-[13.5px] font-semibold tracking-tight text-neutral-900 shadow-[0_2px_8px_rgba(0,0,0,0.06),inset_0_1px_0_rgba(255,255,255,0.95)] transition-all hover:bg-neutral-50 active:scale-[0.98] dark:border-white/15 dark:bg-[#12151c] dark:text-white dark:shadow-[0_2px_8px_rgba(0,0,0,0.4)] dark:hover:bg-[#1a1e27] whitespace-nowrap"
        >
          {doneLabel}
        </button>
      ) : null}
    </motion.div>
  );
}

function shortHash(hash: string): string {
  return hash.length > 18 ? `${hash.slice(0, 10)}...${hash.slice(-8)}` : hash;
}

async function copyText(value: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    // Copy feedback simply does not appear if the browser denies clipboard access.
  }
}

function FeeValue({ value }: { value: string }) {
  return (
    <span className={cn("font-semibold fazer-num", value.startsWith("Free") ? "text-success" : "text-foreground")}>
      {value}
    </span>
  );
}

function ReceiptRow({
  label,
  children,
  motionProps,
}: {
  label: string;
  children: React.ReactNode;
  motionProps?: ReturnType<typeof receiptRowSlideInMotion>;
}) {
  if (motionProps) {
    return (
      <motion.div {...motionProps} className="flex items-center justify-between gap-3 text-[13.5px]">
        <span className="shrink-0 font-medium text-muted-foreground">{label}</span>
        <div className="min-w-0 text-right font-semibold text-foreground">{children}</div>
      </motion.div>
    );
  }
  return (
    <div className="flex items-center justify-between gap-3 text-[13.5px]">
      <span className="shrink-0 font-medium text-muted-foreground">{label}</span>
      <div className="min-w-0 text-right font-semibold text-foreground">{children}</div>
    </div>
  );
}

export function FazerReceiptBrand() {
  return (
    <div className="flex min-w-0 items-center gap-2 leading-none">
      <FazerMark className="h-5 w-auto shrink-0 text-[#315cff]" />
      <span className="text-[15px] font-semibold leading-none tracking-tight text-foreground">fazer.pro</span>
    </div>
  );
}

export function FazerReceiptHeader({ onClose, className }: { onClose?: () => void; className?: string }) {
  return (
    <div className={cn("flex w-full items-center justify-between gap-3", className)}>
      <FazerReceiptBrand />
      {onClose ? (
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-full bg-muted/60 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

export function FazerReceiptCard({
  title,
  subtitle,
  status = "confirmed",
  showHeader = true,
  onClose,
  network,
  networkFee,
  fazerFee,
  txHash,
  expandedRows = [],
  claimLink,
  onDone,
  doneLabel = "Done",
  secondaryAction,
  hideActions = false,
  className,
}: FazerReceiptCardProps) {
  // Fee defaults are network-aware: Arc/testnet gas is sponsored, on Base the network
  // fee is metered and the Fazer fee is free unless the flow passes an explicit value.
  const isArcNetwork = /arc/i.test(network.name);
  const resolvedNetworkFee = networkFee ?? (isArcNetwork ? "Free · Sponsored" : "Base network gas");
  const resolvedFazerFee = fazerFee ?? (isArcNetwork ? "Free · Sponsored" : "0.00 USDC");
  const [expanded, setExpanded] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const reducedMotion = useReducedMotion();
  const hash = txHash?.hash ?? null;
  const explorerUrl = txHash?.explorerUrl ?? null;
  const hasExpandedRows = expandedRows.length > 0;

  const markCopied = (key: string, value: string) => {
    void copyText(value).then(() => {
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((current) => (current === key ? null : current)), 1600);
    });
  };

  const isConfirmed = status === "confirmed";
  const tickMotion = isConfirmed ? receiptTickLiftMotion(reducedMotion) : null;
  const headerMotion = isConfirmed ? receiptHeaderMotion(reducedMotion) : null;
  const cardMotion = isConfirmed ? receiptCardMotion(reducedMotion) : null;
  const footerMotion = isConfirmed ? receiptFooterMotion(4, reducedMotion) : null;
  const rowMotion = (index: number) => (isConfirmed ? receiptRowSlideInMotion(index, reducedMotion) : undefined);

  return (
    <section className={cn("w-full max-w-md mx-auto text-center", className)} aria-live="polite" data-receipt-status={status}>
      {showHeader ? <FazerReceiptHeader onClose={onClose} /> : null}

      {/* Self-contained AnimatePresence with explicit initial={true} overrides any ancestor
          AnimatePresence initial={false}, ensuring the 3-phase GPay choreography (center tick ->
          smooth upward glide -> staggered left-to-right row reveal) always runs on mount and on
          pending -> confirmed transitions. */}
      <AnimatePresence mode="wait" initial>
        <motion.div
          key={`receipt-status-${status}`}
          initial={reducedMotion || isConfirmed ? false : { opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
          transition={{ duration: reducedMotion ? 0 : 0.2, ease: [0.16, 1, 0.3, 1] }}
        >
          <div className={cn("relative z-10 flex justify-center", showHeader ? "mt-3" : "mt-0")}>
            {status === "confirmed" ? (
              <motion.div {...tickMotion} className="will-change-transform">
                <AnimatedSuccessBadge size="md" className="mx-auto" />
              </motion.div>
            ) : status === "pending" ? (
              <div className="grid size-20 place-items-center rounded-full bg-muted/70 text-muted-foreground">
                <RotateCw className="size-8 animate-spin" aria-hidden="true" />
              </div>
            ) : (
              <div className="grid size-20 place-items-center rounded-full bg-destructive text-white shadow-[0_2px_8px_rgba(200,16,46,0.35),inset_0_1px_1px_rgba(255,255,255,0.35)]">
                <AlertCircle className="size-8" aria-hidden="true" />
              </div>
            )}
          </div>

          <motion.div {...(headerMotion ?? {})}>
            <h2 className="mt-3 text-[20px] font-bold tracking-tight text-foreground">{title}</h2>
            {subtitle ? <p className="mx-auto mt-1 max-w-sm text-[13.5px] text-muted-foreground">{subtitle}</p> : null}
          </motion.div>

          <motion.div
            {...(cardMotion ?? {})}
            className="mt-4 w-full rounded-[20px] border border-border/70 bg-muted/40 p-3.5 text-left dark:bg-muted/30"
          >
        <div className="space-y-2.5">
          <ReceiptRow label="Network" motionProps={rowMotion(0)}>
            <span className="inline-flex min-w-0 items-center justify-end gap-1.5">
              {network.icon ? (
                <Image src={network.icon} alt="" width={18} height={18} unoptimized className="size-4.5 rounded-full" />
              ) : null}
              <span className="truncate">{network.name}</span>
            </span>
          </ReceiptRow>
          <ReceiptRow label="Network Fee" motionProps={rowMotion(1)}><FeeValue value={resolvedNetworkFee} /></ReceiptRow>
          <ReceiptRow label="Fazer Fee" motionProps={rowMotion(2)}><FeeValue value={resolvedFazerFee} /></ReceiptRow>
          <ReceiptRow label="Tx Hash" motionProps={rowMotion(3)}>
            {explorerUrl ? (
              <a
                href={explorerUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-[#315cff] transition-colors hover:text-[#274bd9] hover:underline dark:text-[#527dff]"
              >
                <span>View on Explorer</span>
                <ArrowUpRight className="size-3.5" aria-hidden="true" />
              </a>
            ) : hash ? (
              <span className="fazer-mono text-[12.5px]">{shortHash(hash)}</span>
            ) : status === "pending" ? (
              <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-muted-foreground">
                <RotateCw className="size-3.5 animate-spin" aria-hidden="true" />
                <span>{txHash?.pendingLabel ?? `Confirming on ${network.name}...`}</span>
              </span>
            ) : (
              <span className="text-muted-foreground">Confirmed</span>
            )}
          </ReceiptRow>
        </div>

        {hasExpandedRows ? (
          <>
            <AnimatePresence initial={false}>
              {expanded ? (
                <motion.div
                  key="expanded-receipt-rows"
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
                  className="overflow-hidden"
                >
                  <div className="mt-2.5 space-y-2.5 border-t fazer-hairline pt-2.5">
                    {expandedRows.map((row) => (
                      <ReceiptRow key={row.label} label={row.label}>
                        <span className="inline-flex min-w-0 items-center justify-end gap-1.5">
                          <span className={cn("min-w-0 truncate", row.mono && "fazer-mono text-[12.5px]")}>{row.value}</span>
                          {row.copyValue ? (
                            <button
                              type="button"
                              aria-label={`Copy ${row.label}`}
                              onClick={() => markCopied(`row:${row.label}`, row.copyValue!)}
                              className="grid size-6 shrink-0 cursor-pointer place-items-center rounded-full text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
                            >
                              {copiedKey === `row:${row.label}` ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
                            </button>
                          ) : null}
                        </span>
                      </ReceiptRow>
                    ))}
                  </div>
                </motion.div>
              ) : null}
            </AnimatePresence>
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded((value) => !value)}
              className="mt-2 flex w-full cursor-pointer items-center justify-center gap-1 border-t fazer-hairline pt-2 text-[12.5px] font-semibold text-muted-foreground transition-colors hover:text-foreground"
            >
              {expanded ? "Collapse" : "Expand"}
              {expanded ? <ChevronUp className="size-3.5" aria-hidden="true" /> : <ChevronDown className="size-3.5" aria-hidden="true" />}
            </button>
          </>
        ) : null}
          </motion.div>

          {claimLink ? (
            <motion.div
              {...(footerMotion ?? {})}
              className="mt-3 flex items-center gap-2 rounded-full border border-border/60 bg-muted/30 py-1.5 pl-4 pr-1.5"
            >
              <span className="min-w-0 flex-1 truncate text-left text-[12.5px] font-medium fazer-mono text-foreground">{claimLink.url}</span>
              <button
                type="button"
                onClick={() => markCopied("claim", claimLink.url)}
                className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-full bg-background px-3 text-[12px] font-semibold text-foreground shadow-xs transition-colors hover:bg-muted"
              >
                {copiedKey === "claim" ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
                {copiedKey === "claim" ? "Copied" : "Copy"}
              </button>
              {claimLink.telegramShareUrl ? (
                <a
                  href={claimLink.telegramShareUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-8 shrink-0 items-center rounded-full bg-[#315cff] px-3 text-[12px] font-semibold text-white"
                >
                  Share on Telegram
                </a>
              ) : null}
            </motion.div>
          ) : null}

          {!hideActions ? (
            <FazerReceiptActions
              onDone={onDone}
              doneLabel={doneLabel}
              secondaryAction={secondaryAction}
              motionProps={footerMotion ?? {}}
            />
          ) : null}
        </motion.div>
      </AnimatePresence>
    </section>
  );
}

export function FazerReceiptSheet({
  isOpen,
  onClose,
  zIndex = "z-[120]",
  ...cardProps
}: FazerReceiptCardProps & { isOpen: boolean; onClose: () => void; zIndex?: string }) {
  return (
    <DrawerPortal isOpen={isOpen} onClose={onClose} zIndex={zIndex}>
      <motion.div
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
        className="max-h-[88dvh] w-full max-w-lg flex flex-col overflow-hidden rounded-t-[28px] border-t border-border bg-card shadow-2xl"
      >
        <div className="mx-auto mt-3 h-1.5 w-11 shrink-0 rounded-full bg-muted-foreground/25" />
        <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar px-5">
          <div className="pt-3">
            <FazerReceiptCard {...cardProps} onClose={onClose} onDone={cardProps.onDone ?? onClose} hideActions />
          </div>
        </div>
        <WizardFooter>
          <FazerReceiptActions
            onDone={cardProps.onDone ?? onClose}
            doneLabel={cardProps.doneLabel}
            secondaryAction={cardProps.secondaryAction}
          />
        </WizardFooter>
      </motion.div>
    </DrawerPortal>
  );
}
