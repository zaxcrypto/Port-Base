"use client";

import { ArrowDownToLine, ArrowUpFromLine, Gift, HandCoins } from "lucide-react";
import { useVaults } from "../vault-context";
import { Skeleton } from "@/components/ui/skeleton";

interface EarnOverviewHeroProps {
  onDepositClick: () => void;
  onWithdrawClick: () => void;
  onClaimClick: () => void;
  /** Base Mainnet only: borrowing is unavailable on the testnet rail. */
  onBorrowClick?: () => void;
}

export function EarnOverviewHero({
  onDepositClick,
  onWithdrawClick,
  onClaimClick,
  onBorrowClick,
}: EarnOverviewHeroProps) {
  const {
    totalPositionValue,
    totalEarnings,
    totalBorrowedUsd,
    netWorthUsd,
    averageApy,
    activePositionsCount,
    borrowPositions,
    claimableRewards,
    stateReady,
  } = useVaults();

  const pendingRewardsCount = claimableRewards.filter((r) => r.status === "claimable").length;
  const hasBorrows = borrowPositions.length > 0;
  const heroValue = hasBorrows ? netWorthUsd : totalPositionValue;
  const heroLabel = hasBorrows ? "Net Worth" : "Total Earning Position";

  const allActions = [
    {
      key: "deposit",
      label: "Deposit",
      icon: ArrowDownToLine,
      onClick: onDepositClick,
      disabled: false,
      badge: 0,
    },
    {
      key: "borrow",
      label: "Borrow",
      icon: HandCoins,
      onClick: onBorrowClick,
      disabled: false,
      badge: 0,
    },
    {
      key: "withdraw",
      label: "Withdraw",
      icon: ArrowUpFromLine,
      onClick: onWithdrawClick,
      disabled: activePositionsCount === 0,
      badge: 0,
    },
    {
      key: "rewards",
      label: "Rewards",
      icon: Gift,
      onClick: onClaimClick,
      disabled: false,
      badge: pendingRewardsCount,
    },
  ];
  const actions = allActions.flatMap((action) =>
    action.key !== "borrow" ? [action] : onBorrowClick ? [{ ...action, onClick: onBorrowClick }] : [],
  );

  return (
    <div>
      <div className="relative overflow-hidden rounded-[24px] md:rounded-[28px] bg-theme-hero text-white p-5 sm:p-7 md:p-8 shadow-md select-none transition-all">
        {/* Subtle Specular Ambient Glow overlay */}
        <div
          className="pointer-events-none absolute -top-24 -right-20 h-64 w-64 rounded-full bg-white/[0.04] blur-3xl"
          aria-hidden="true"
        />

        {/* Main Big Balance */}
        <div className="relative z-10 flex items-start justify-between mb-4 pt-0.5">
          <div>
            <p className="text-[13px] sm:text-[14px] font-medium text-white/80">{heroLabel}</p>
            {stateReady ? (
              <div className="flex items-baseline gap-2 mt-1">
                <span className="text-[44px] sm:text-[52px] md:text-[58px] font-bold tracking-tight text-white leading-none">
                  ${heroValue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
                <span className="text-[16px] sm:text-[18px] font-semibold text-white/80">USDC</span>
              </div>
            ) : (
              <Skeleton className="h-12 sm:h-14 w-52 mt-2 bg-white/15" />
            )}
          </div>
        </div>

        {/* 3 Metrics Row */}
        <div className="relative z-10 grid grid-cols-3 gap-2.5 pt-3 border-t border-white/15">
          {stateReady ? (
            <>
              <div>
                <p className="text-[11px] text-white/70">Earn Deposits</p>
                <p className="text-[14px] sm:text-[16px] font-bold text-white mt-0.5 truncate">
                  ${totalPositionValue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </p>
              </div>

              <div>
                <p className="text-[11px] text-white/70">{hasBorrows ? "Borrowed Debt" : "Total Earnings"}</p>
                <p className="text-[14px] sm:text-[16px] font-bold text-white mt-0.5 truncate">
                  ${(hasBorrows ? totalBorrowedUsd : totalEarnings).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </p>
              </div>

              <div>
                <p className="text-[11px] text-white/70">Net APY</p>
                <p className="text-[14px] sm:text-[16px] font-bold text-white mt-0.5 truncate">
                  {averageApy.toFixed(2)}%
                </p>
              </div>
            </>
          ) : (
            [0, 1, 2].map((i) => (
              <div key={i}>
                <p className="text-[11px] text-white/70">{["Earn Deposits", "Borrowed Debt", "Net APY"][i]}</p>
                <Skeleton className="h-4 w-16 mt-1.5 bg-white/15" />
              </div>
            ))
          )}
        </div>
      </div>

      {/* Glassmorphism Quick Action Bar */}
      <div className={`mt-3 rounded-[22px] bg-card/85 dark:bg-card/75 backdrop-blur-md border border-border/80 p-1.5 shadow-xs grid ${actions.length === 4 ? "grid-cols-4" : "grid-cols-3"} gap-1.5 select-none`}>
        {actions.map((action) => {
          const Icon = action.icon;
          return (
            <button
              key={action.key}
              type="button"
              onClick={action.onClick}
              disabled={action.disabled}
              className="relative flex flex-col items-center justify-center gap-1 py-2.5 px-1 rounded-[16px] bg-muted/45 hover:bg-muted/80 dark:bg-white/[0.04] dark:hover:bg-white/[0.08] text-foreground text-[11.5px] font-semibold transition-all cursor-pointer active:scale-95 disabled:opacity-45 disabled:cursor-not-allowed"
            >
              <span className="relative">
                <Icon className="size-4" />
                {action.badge > 0 ? (
                  <span className="absolute -top-1.5 -right-2 inline-flex items-center justify-center min-w-3.5 h-3.5 px-0.5 rounded-full bg-theme-btn text-white text-[9px] font-bold leading-none">
                    {action.badge}
                  </span>
                ) : null}
              </span>
              <span className="leading-none whitespace-nowrap">{action.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
