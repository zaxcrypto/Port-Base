"use client";

import Image from "next/image";
import { Clock, RotateCcw } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { useGateway } from "../gateway-context";
import { cn } from "@/lib/utils";

type GatewayTab = "claim" | "deposit" | "history";

interface GatewayBalanceCardProps {
  activeTab: GatewayTab | null;
  onTabChange: (tab: GatewayTab) => void;
}

export function GatewayBalanceCard({
  activeTab,
  onTabChange,
}: GatewayBalanceCardProps) {
  const {
    availableBalance,
    totalIndexingAmount,
    isInitialLoading,
    isRefreshing,
    refreshGateway,
  } = useGateway();

  const totalBalance = availableBalance + totalIndexingAmount;

  const tabs: { id: GatewayTab; label: string }[] = [
    { id: "deposit", label: "Deposit" },
    { id: "claim", label: "Mint" },
    { id: "history", label: "Activity" },
  ];

  return (
    <div className="rounded-[28px] sm:rounded-[32px] bg-card border border-border/80 shadow-xs p-4 sm:p-5 select-none overflow-hidden space-y-3.5">
      {/* Top Middle Balance: Clean, elegant font weight matching Fazer design system */}
      <div className="flex items-center justify-center gap-2 pt-0.5 pb-0.5 whitespace-nowrap overflow-hidden">
        <span className="text-[13.5px] sm:text-[14.5px] font-medium text-muted-foreground">
          Your Gateway Balance :
        </span>
        <div className="flex items-center gap-1.5">
          {isInitialLoading ? (
            <Skeleton className="h-5 w-20 rounded-full" />
          ) : (
            <span className="text-[18px] sm:text-[21px] font-semibold text-foreground tracking-tight leading-none">
              {totalBalance.toLocaleString("en-US", {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}
            </span>
          )}
          <Image
            src="/brand/usdc-token.svg"
            alt="USDC"
            width={20}
            height={20}
            className="size-4 sm:size-4.5 rounded-full shrink-0"
          />
        </div>
        <button
          type="button"
          onClick={() => void refreshGateway()}
          disabled={isRefreshing}
          className="text-muted-foreground/60 hover:text-foreground transition-colors p-1 rounded-full hover:bg-muted/60 cursor-pointer disabled:opacity-50"
          title="Refresh live Gateway balance"
        >
          <RotateCcw className={cn("size-3.5", isRefreshing && "animate-spin")} />
        </button>
      </div>

      {/* 2 Breakdown Lines (Strictly Single Line on both Mobile & Desktop) */}
      <div className="space-y-2">
        {/* Row 1: Ready To Mint (with neat USDC logo) */}
        <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 sm:px-4 sm:py-3 rounded-2xl bg-muted/40 border border-border/70 whitespace-nowrap overflow-hidden">
          <div className="flex items-center gap-2 min-w-0">
            <Image
              src="/brand/usdc-token.svg"
              alt="USDC"
              width={18}
              height={18}
              className="size-4 sm:size-4.5 rounded-full shrink-0"
            />
            <span className="text-[13px] sm:text-[13.5px] font-semibold text-foreground truncate">
              Ready To Mint :
            </span>
          </div>

          <div className="flex items-baseline gap-1 shrink-0 font-extrabold text-[14.5px] sm:text-[15.5px] text-foreground tracking-tight">
            {isInitialLoading ? (
              <Skeleton className="h-4.5 w-20 rounded-full" />
            ) : (
              <>
                <span>
                  {availableBalance.toLocaleString("en-US", {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}
                </span>
                <span className="text-[11px] sm:text-[11.5px] font-bold text-muted-foreground">
                  USDC
                </span>
              </>
            )}
          </div>
        </div>

        {/* Row 2: Balance Indexing */}
        <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 sm:px-4 sm:py-3 rounded-2xl bg-muted/40 border border-border/70 whitespace-nowrap overflow-hidden">
          <div className="flex items-center gap-2 min-w-0">
            {totalIndexingAmount > 0 ? (
              <div className="relative flex items-center justify-center size-4.5 shrink-0">
                <Clock className="size-4 text-sky-600 dark:text-sky-400 stroke-[2.2] animate-pulse" />
                <span className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-sky-500 animate-ping" />
                <span className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-sky-500" />
              </div>
            ) : (
              <Clock className="size-4 text-muted-foreground stroke-[2] shrink-0" />
            )}
            <span className="text-[13px] sm:text-[13.5px] font-semibold text-foreground truncate">
              Balance Indexing :
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isInitialLoading ? (
              <Skeleton className="h-4.5 w-20 rounded-full" />
            ) : (
              <div
                className={cn(
                  "flex items-baseline gap-1 font-extrabold text-[14.5px] sm:text-[15.5px] tracking-tight",
                  totalIndexingAmount > 0 ? "text-sky-600 dark:text-sky-400" : "text-muted-foreground"
                )}
              >
                <span>
                  {totalIndexingAmount.toLocaleString("en-US", {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}
                </span>
                <span className="text-[11px] sm:text-[11.5px] font-bold text-muted-foreground">
                  USDC
                </span>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 3 Action Buttons inside the box at the bottom: [ Claim ] [ Deposit ] [ Activity ] */}
      <div className="grid grid-cols-3 gap-2 sm:gap-2.5 pt-0.5">
        {tabs.map((tab) => {
          const isSelected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onTabChange(tab.id)}
              className={cn(
                "h-10 sm:h-10.5 rounded-full text-[13px] sm:text-[13.5px] font-semibold tracking-tight transition-all flex items-center justify-center select-none cursor-pointer border",
                isSelected
                  ? "bg-theme-btn text-white border-transparent shadow-md font-bold scale-[1.02]"
                  : "bg-slate-50 dark:bg-secondary text-foreground border-border/80 shadow-2xs hover:border-foreground/30 hover:bg-muted/70 hover:scale-[1.01] active:scale-95"
              )}
            >
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
