"use client";

import { useState, useRef, useEffect, useId } from "react";
import { Search, ArrowUpDown, ChevronDown, Check } from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { cn } from "@/lib/utils";
import { useNetworkMode } from "@/lib/network-mode-client";
import type { VaultNetwork } from "../types";

export type VaultSortOption = "apy" | "tvl" | "liquidity";

interface VaultFiltersBarProps {
  searchQuery: string;
  onSearchChange: (q: string) => void;
  selectedNetwork: "All" | VaultNetwork;
  onNetworkChange: (net: "All" | VaultNetwork) => void;
  sortBy: VaultSortOption;
  onSortChange: (sort: VaultSortOption) => void;
}

const sortOptions: Array<{ key: VaultSortOption; label: string }> = [
  { key: "tvl", label: "Total Deposits" },
  { key: "apy", label: "Highest APY" },
  { key: "liquidity", label: "Liquidity" },
];

export function VaultFiltersBar({
  searchQuery,
  onSearchChange,
  selectedNetwork,
  onNetworkChange,
  sortBy,
  onSortChange,
}: VaultFiltersBarProps) {
  const [networkMode] = useNetworkMode();
  const filterLayoutId = useId();
  const isMainnet = networkMode === "mainnet";
  const networks: Array<"All" | VaultNetwork> = ["All", "Arc"];
  const [isSortOpen, setIsSortOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setIsSortOpen(false);
      }
    }
    if (isSortOpen) {
      document.addEventListener("mousedown", handleClickOutside);
      return () => document.removeEventListener("mousedown", handleClickOutside);
    }
  }, [isSortOpen]);

  const activeSortLabel = sortOptions.find((o) => o.key === sortBy)?.label || "Total Deposits";

  return (
    <div className="flex flex-col gap-2 pt-0.5 pb-2">
      {/* Search + sort share one horizontal toolbar row at every width. */}
      <div className="flex items-center gap-2 overflow-visible">
        <div className="relative min-w-0 flex-1">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Filter vaults by name or curator..."
            className="w-full h-9 sm:h-10 pl-10 pr-4 rounded-full bg-card border border-border/80 text-foreground text-xs placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/20 shadow-2xs transition-all"
          />
          {searchQuery ? (
            <button
              type="button"
              onClick={() => onSearchChange("")}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground hover:text-foreground cursor-pointer px-1"
            >
              Clear
            </button>
          ) : null}
        </div>

        {/* Fazer Custom Curved Sort Dropdown Menu */}
        <div className="relative shrink-0" ref={dropdownRef}>
          <button
            type="button"
            onClick={() => setIsSortOpen((prev) => !prev)}
            className="h-9 sm:h-10 inline-flex items-center gap-1.5 px-3 rounded-full bg-card border border-border/80 text-[11.5px] font-medium text-foreground shadow-2xs hover:bg-muted/40 active:scale-95 transition-all cursor-pointer select-none whitespace-nowrap"
          >
            <ArrowUpDown className="size-3 text-muted-foreground" />
            <span>
              <span className="hidden sm:inline">Sort: </span>
              {activeSortLabel}
            </span>
            <ChevronDown
              className={cn(
                "size-3 text-muted-foreground transition-transform duration-200",
                isSortOpen && "rotate-180"
              )}
            />
          </button>

          {/* Curved Floating Dropdown Box */}
          <AnimatePresence>
            {isSortOpen ? (
              <motion.div
                initial={{ opacity: 0, scale: 0.95, y: -4 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.95, y: -4 }}
                transition={{ duration: 0.15, ease: "easeOut" }}
                className="absolute right-0 top-full mt-2 z-40 w-48 rounded-[28px] bg-card border border-border shadow-[0_12px_32px_rgba(0,0,0,0.08)] dark:shadow-[0_16px_36px_rgba(0,0,0,0.6)] p-2 select-none"
              >
                <div className="space-y-1">
                  {sortOptions.map((opt) => {
                    const isSelected = sortBy === opt.key;
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => {
                          onSortChange(opt.key);
                          setIsSortOpen(false);
                        }}
                        className={cn(
                          "w-full flex items-center justify-between px-4 py-2.5 rounded-[20px] text-[13px] font-semibold transition-colors cursor-pointer text-left",
                          isSelected
                            ? "bg-muted text-foreground"
                            : "text-muted-foreground hover:bg-muted/70 hover:text-foreground"
                        )}
                      >
                        <span>{opt.label}</span>
                        {isSelected ? (
                          <Check className="size-3.5 text-primary stroke-[2.5]" />
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </motion.div>
            ) : null}
          </AnimatePresence>
        </div>
      </div>

      {/* Network pills: Theme-Adaptive Segmented Control (testnet-only: Base mainnet has one rail) */}
      {!isMainnet ? (
        <div className="flex items-center overflow-visible text-xs select-none">
          <div className="inline-flex items-center p-1 rounded-full bg-muted/80 border border-border/60 gap-0.5 shrink-0">
            {networks.map((net) => {
              const isSelected = selectedNetwork === net;
              return (
                <button
                  key={net}
                  type="button"
                  onClick={() => onNetworkChange(net)}
                  className={`relative px-3.5 py-1 rounded-full text-[11.5px] font-semibold transition-colors cursor-pointer select-none ${
                    isSelected
                      ? "text-foreground font-bold"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {isSelected ? (
                    <motion.div
                      layoutId={`active-vault-network-filter-${filterLayoutId}`}
                      className="absolute inset-0 rounded-full bg-card shadow-xs border border-border/80 dark:bg-gradient-to-b dark:from-white/[0.09] dark:via-white/[0.05] dark:to-white/[0.02] dark:border-white/[0.1] dark:shadow-[inset_0_1px_0.5px_rgba(255,255,255,0.1),0_2px_6px_rgba(0,0,0,0.25)]"
                      transition={{ type: "spring", stiffness: 450, damping: 35 }}
                    />
                  ) : null}
                  <span className="relative z-10">{net}</span>
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
