"use client";

import { useState } from "react";
import { Check, History, X } from "lucide-react";
import { motion } from "motion/react";
import { DrawerPortal } from "@/components/drawer-shell";
import { GlassTabs } from "@/components/glass-tabs";
import { getCuratorLogo } from "@/lib/curator-registry";
import { STACKED_CARD_CLASS, STACKED_CARD_OVERLAP } from "@/lib/stacked-card";
import { getTokenLogo } from "@/lib/token-registry";
import { registryEntryBySymbol } from "@/lib/tokenized-stock-registry";
import { cn } from "@/lib/utils";
import { useVaults } from "../vault-context";
import type { Vault, VaultTransaction } from "../types";
import { SafeLogo } from "./safe-logo";

type TxFilter = "all" | "earn" | "borrow" | "rewards";

const PAGE_SIZE = 10;

const filterMatches: Record<Exclude<TxFilter, "all">, Array<VaultTransaction["type"]>> = {
  earn: ["deposit", "withdraw"],
  borrow: ["borrow", "repay"],
  rewards: ["claim"],
};

const FILTER_PILLS: Array<{ key: TxFilter; label: string }> = [
  { key: "all", label: "All" },
  { key: "earn", label: "Earn" },
  { key: "borrow", label: "Borrow" },
  { key: "rewards", label: "Rewards" },
];

const typeMeta: Record<VaultTransaction["type"], { label: string; sign: "+" | "-"; green: boolean }> = {
  deposit: { label: "USDC Deposit", sign: "+", green: false },
  withdraw: { label: "USDC Withdrawal", sign: "-", green: false },
  borrow: { label: "USDC Borrow", sign: "+", green: true },
  repay: { label: "Debt Repay", sign: "-", green: false },
  claim: { label: "Reward Claim", sign: "+", green: true },
};

function formatTxDate(date: string): string {
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return date;
  return `${d.toLocaleDateString("en-US", { month: "short", day: "numeric" })}, ${d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`;
}

function shortRef(ref: string): string {
  if (!ref || ref.length <= 14) return ref;
  return `${ref.slice(0, 6)}...${ref.slice(-4)}`;
}

const TX_HASH_PATTERN = /^0x[0-9a-fA-F]{8,}$/;

function explorerTxUrl(txHash: string): string {
  return `https://basescan.org/tx/${txHash}`;
}

/** Solid green circle with a white tick - the completed-state marker inside the details sheet. */
function CompletedTick() {
  return (
    <span
      aria-label="Completed"
      title="Completed"
      className="shrink-0 inline-flex size-4 items-center justify-center rounded-full bg-success"
    >
      <Check className="size-2.5 stroke-[3.5] text-white" aria-hidden="true" />
    </span>
  );
}

interface RowLogo {
  symbol: string;
  src?: string;
}

function vaultLogoFor(tx: VaultTransaction, vaults: Vault[]): RowLogo {
  const match =
    vaults.find((vault) => tx.vaultId && vault.id.toLowerCase() === tx.vaultId.toLowerCase()) ??
    vaults.find((vault) => vault.name === tx.vaultName);
  const src = match ? match.curator.logoUrl || getCuratorLogo(match.curator.name) : "/brand/tokens/morpho.svg";
  return { symbol: match?.name ?? "Morpho", src };
}

function collateralLogoFor(vaultName: string): RowLogo {
  const symbol = /^([A-Za-z0-9]+)\s+Collateral/i.exec(vaultName)?.[1]?.toUpperCase() ?? "";
  const entry = symbol ? registryEntryBySymbol(symbol) : null;
  return { symbol: entry?.bareTicker ?? symbol ?? "?", src: entry?.icon ?? undefined };
}

/** The two overlapping logos on the left of each row: back circle left, front circle right. */
function rowLogosFor(tx: VaultTransaction, vaults: Vault[]): { back: RowLogo; front: RowLogo } {
  const usdc: RowLogo = { symbol: "USDC", src: getTokenLogo("USDC") };
  switch (tx.type) {
    case "borrow":
    case "repay":
      return { back: collateralLogoFor(tx.vaultName), front: usdc };
    case "claim":
      return { back: { symbol: tx.asset, src: getTokenLogo(tx.asset) }, front: vaultLogoFor(tx, vaults) };
    default:
      return { back: usdc, front: vaultLogoFor(tx, vaults) };
  }
}

function LogoPair({ back, front }: { back: RowLogo; front: RowLogo }) {
  return (
    <span className="relative flex items-center shrink-0" aria-hidden="true">
      <span className="size-8 rounded-full overflow-hidden ring-2 ring-card bg-card">
        <SafeLogo src={back.src} symbol={back.symbol} size={32} />
      </span>
      <span className="size-8 rounded-full overflow-hidden ring-2 ring-card bg-card -ml-3">
        <SafeLogo src={front.src} symbol={front.symbol} size={32} />
      </span>
    </span>
  );
}

/**
 * The canonical Transaction details sheet for one vault action: LogoPair hero, then the grouped
 * metadata card (status, amount, vault, date, transaction hash link).
 */
function VaultTxDetailsSheet({ tx, vaults, onClose }: { tx: VaultTransaction; vaults: Vault[]; onClose: () => void }) {
  const meta = typeMeta[tx.type] ?? typeMeta.deposit;
  const hashLink = tx.txHash && TX_HASH_PATTERN.test(tx.txHash) ? explorerTxUrl(tx.txHash) : null;
  const logos = rowLogosFor(tx, vaults);
  return (
    <motion.div
      role="dialog"
      aria-modal="true"
      aria-label="Transaction details"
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
          Transaction details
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
        <div className="flex flex-col items-center text-center">
          <span className="scale-150 origin-center mb-1">
            <LogoPair back={logos.back} front={logos.front} />
          </span>
          <span className="mt-2.5 text-[15px] font-bold tracking-tight text-foreground">{meta.label}</span>
          <span className={cn("mt-1 text-[26px] font-bold tracking-tight fazer-num", meta.green ? "text-success" : "text-foreground")}>
            {meta.sign}${tx.amount.toFixed(2)} {tx.asset}
          </span>
        </div>

        <dl className="rounded-[22px] bg-muted/40 dark:bg-muted/20 border border-border/60 px-4 py-3 space-y-2.5 text-[12.5px] sm:text-[13px]">
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">Status</dt>
            <dd className="flex items-center gap-1.5 font-semibold text-success">
              {tx.status === "completed" ? <CompletedTick /> : null}
              {tx.status.charAt(0).toUpperCase() + tx.status.slice(1)}
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">Amount</dt>
            <dd className="font-semibold text-foreground fazer-num">
              {meta.sign}${tx.amount.toFixed(2)} {tx.asset}
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">Vault</dt>
            <dd className="font-semibold text-foreground text-right truncate max-w-[60%]">{tx.vaultName}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">Date</dt>
            <dd className="font-semibold text-foreground">{formatTxDate(tx.date)}</dd>
          </div>
          <div className="flex justify-between items-center gap-3">
            <dt className="text-muted-foreground shrink-0">Transaction</dt>
            <dd className="min-w-0">
              {hashLink ? (
                <a
                  href={hashLink}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="fazer-mono text-[12px] font-semibold text-[#315cff] hover:text-[#274bd9] hover:underline underline-offset-2 dark:text-[#527dff] whitespace-nowrap"
                >
                  {shortRef(tx.txHash!)}
                </a>
              ) : (
                <span className="fazer-mono text-[12px] font-semibold text-foreground whitespace-nowrap">{shortRef(tx.demoRef)}</span>
              )}
            </dd>
          </div>
        </dl>
      </div>
    </motion.div>
  );
}

export function VaultActivityList() {
  const { transactions, vaults } = useVaults();
  const [filter, setFilter] = useState<TxFilter>("all");
  const [selectedTx, setSelectedTx] = useState<VaultTransaction | null>(null);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  const filteredTx = transactions.filter((tx) => {
    if (filter === "all") return true;
    return filterMatches[filter].includes(tx.type);
  });
  const visibleTx = filteredTx.slice(0, visibleCount);

  return (
    <div className="space-y-2.5 pt-0.5 pb-4 select-none">
      <GlassTabs
        tabs={FILTER_PILLS}
        active={filter}
        onChange={(next) => {
          setFilter(next);
          setVisibleCount(PAGE_SIZE);
          setSelectedTx(null);
        }}
        ariaLabel="Filter vault activity"
        fluid
      />

      {filteredTx.length === 0 ? (
        <div className="py-12 px-4 text-center select-none rounded-[22px] bg-card border border-border/80">
          <div className="size-14 rounded-full bg-muted/60 text-muted-foreground flex items-center justify-center mx-auto mb-3">
            <History className="size-6" />
          </div>
          <h3 className="text-[16px] font-bold text-foreground">No Transactions Recorded</h3>
          <p className="text-xs text-muted-foreground mt-1 max-w-sm mx-auto">
            Vault, borrow, and reward activity will appear here once your first transaction confirms on Base.
          </p>
        </div>
      ) : (
        <>
          <div className="flex flex-col">
            {visibleTx.map((tx, index) => {
              const meta = typeMeta[tx.type] ?? typeMeta.deposit;
              const logos = rowLogosFor(tx, vaults);
              return (
                <button
                  key={tx.id}
                  type="button"
                  onClick={() => setSelectedTx(tx)}
                  className={cn(
                    "w-full px-[18px] py-4 sm:px-5 sm:py-[18px] flex items-center justify-between gap-3 text-left cursor-pointer active:scale-[0.995]",
                    STACKED_CARD_CLASS,
                    index > 0 && STACKED_CARD_OVERLAP,
                  )}
                >
                  <div className="min-w-0 flex-1 flex items-center gap-3">
                    <LogoPair back={logos.back} front={logos.front} />
                    <div className="min-w-0 flex-1">
                      <span className="block font-bold text-[14px] text-foreground truncate">{meta.label}</span>
                      <p className="text-[11.5px] text-muted-foreground mt-0.5 truncate">{tx.vaultName}</p>
                    </div>
                  </div>

                  <div className="shrink-0 text-right whitespace-nowrap">
                    <p className={cn("text-[14px] font-bold fazer-num", meta.green ? "text-success" : "text-foreground")}>
                      {meta.sign}${tx.amount.toFixed(2)} {tx.asset}
                    </p>
                    <p className="text-[11px] text-muted-foreground mt-0.5">{formatTxDate(tx.date)}</p>
                  </div>
                </button>
              );
            })}
          </div>

          {filteredTx.length > visibleCount ? (
            <button
              type="button"
              onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}
              className="w-full py-2.5 rounded-full bg-muted/60 hover:bg-muted text-[12.5px] font-semibold text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
            >
              Show more
            </button>
          ) : null}
        </>
      )}

      <DrawerPortal isOpen={selectedTx != null} onClose={() => setSelectedTx(null)}>
        {selectedTx ? <VaultTxDetailsSheet tx={selectedTx} vaults={vaults} onClose={() => setSelectedTx(null)} /> : null}
      </DrawerPortal>
    </div>
  );
}
