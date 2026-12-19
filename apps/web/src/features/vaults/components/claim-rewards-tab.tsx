"use client";

import { useState } from "react";
import Image from "next/image";
import { Gift, Check, RotateCw, ChevronDown } from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { useVaults } from "../vault-context";
import { useNetworkMode } from "@/lib/network-mode-client";
import { getTokenLogo } from "@/lib/token-registry";
import { cn } from "@/lib/utils";

export function ClaimRewardsTab() {
  const { claimableRewards, claimReward, claimAllRewards } = useVaults();
  const [networkMode] = useNetworkMode();
  const isMainnet = networkMode === "mainnet";
  const [claimingId, setClaimingId] = useState<string | null>(null);
  const [isClaimingAll, setIsClaimingAll] = useState(false);
  const [successToast, setSuccessToast] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());

  const availableRewards = claimableRewards.filter((r) => r.status === "claimable");
  const totalUsdClaimable = availableRewards.reduce((acc, r) => acc + r.usdValue, 0);

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const handleClaimSingle = async (rewardId: string, token: string) => {
    setClaimingId(rewardId);
    try {
      await claimReward(rewardId);
      setSuccessToast(`Claimed ${token} successfully!`);
      setTimeout(() => setSuccessToast(null), 3500);
    } finally {
      setClaimingId(null);
    }
  };

  const handleClaimAll = async () => {
    setIsClaimingAll(true);
    try {
      await claimAllRewards();
      setSuccessToast("All rewards claimed successfully!");
      setTimeout(() => setSuccessToast(null), 3500);
    } finally {
      setIsClaimingAll(false);
    }
  };

  return (
    <div className="space-y-4 pt-1 pb-4 select-none">

      {successToast ? (
        <div className="flex items-center gap-2 p-3 rounded-2xl bg-success/10 text-success border border-success/20 text-xs font-semibold animate-in fade-in zoom-in-95 duration-150">
          <Check className="size-4" />
          <span>{successToast}</span>
        </div>
      ) : null}

      {/* Summary Header */}
      {availableRewards.length > 0 ? (
        <div className="rounded-[22px] bg-card border border-border/80 p-4 sm:p-5 flex items-center justify-between gap-2.5 shadow-xs">
          <div className="min-w-0">
            <span className="block text-[11.5px] sm:text-xs text-muted-foreground whitespace-nowrap">Total Claimable Value</span>
            <p className="text-[20px] sm:text-[24px] font-bold text-foreground mt-0.5 fazer-num whitespace-nowrap">
              ${totalUsdClaimable.toFixed(2)}{" "}
              <span className="text-xs font-medium text-muted-foreground">USD</span>
            </p>
          </div>

          <button
            type="button"
            disabled={isClaimingAll}
            onClick={handleClaimAll}
            className="h-10 px-4 sm:px-5 rounded-full bg-theme-btn text-white text-xs font-semibold shadow-none hover:brightness-110 active:scale-95 transition-all cursor-pointer flex items-center gap-1.5 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            {isClaimingAll ? <RotateCw className="size-3.5 animate-spin" /> : null}
            <span className="sm:hidden">Claim All</span>
            <span className="hidden sm:inline">Claim All Rewards</span>
          </button>
        </div>
      ) : null}

      {/* Rewards List */}
      {availableRewards.length === 0 ? (
        <div className="py-12 px-4 text-center select-none rounded-[22px] bg-card border border-border/80">
          <div className="size-14 rounded-full bg-muted/60 text-muted-foreground flex items-center justify-center mx-auto mb-3">
            <Gift className="size-6" />
          </div>
          <h3 className="text-[16px] font-bold text-foreground">No Claimable Campaign Rewards</h3>
          <p className="text-xs text-muted-foreground mt-1 max-w-sm mx-auto">
            No pending external incentives.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {availableRewards.map((reward) => {
            const isClaiming = claimingId === reward.id;
            const isExpanded = expandedIds.has(reward.id);

            return (
              <div
                key={reward.id}
                className="rounded-[22px] bg-card border border-border/80 p-4 sm:p-5 shadow-xs hover:border-border transition-all"
              >
                {/* Main Row */}
                <div className="flex items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => toggleExpand(reward.id)}
                    className="flex items-center gap-3 text-left group cursor-pointer focus:outline-none flex-1 min-w-0"
                    title={isExpanded ? "Click to collapse details" : "Click to view campaign details"}
                  >
                    <div className="size-10 rounded-full overflow-hidden shrink-0 ring-1 ring-border/40 bg-muted flex items-center justify-center shadow-2xs">
                      <Image
                        src={getTokenLogo(reward.token)}
                        alt={reward.token}
                        width={40}
                        height={40}
                        className="size-full object-cover group-hover:scale-105 transition-transform"
                      />
                    </div>

                    <div className="flex items-center gap-2 min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-bold text-[15px] text-foreground">
                          {reward.amount} {reward.token}
                        </span>
                        <span className="text-xs text-muted-foreground">(${reward.usdValue.toFixed(2)})</span>
                      </div>
                      <ChevronDown
                        className={cn(
                          "size-4 text-muted-foreground transition-transform duration-200 group-hover:text-foreground shrink-0",
                          isExpanded && "rotate-180"
                        )}
                      />
                    </div>
                  </button>

                  <button
                    type="button"
                    disabled={isClaiming || isClaimingAll}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleClaimSingle(reward.id, reward.token);
                    }}
                    className="h-9 px-4 rounded-full bg-muted/80 hover:bg-muted text-foreground text-xs font-semibold transition-all cursor-pointer flex items-center gap-1.5 disabled:opacity-50 shrink-0"
                  >
                    {isClaiming ? <RotateCw className="size-3 animate-spin" /> : null}
                    <span>Claim</span>
                  </button>
                </div>

                {/* Smooth Expandable Details Section */}
                <AnimatePresence initial={false}>
                  {isExpanded ? (
                    <motion.div
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: "auto", opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                      className="overflow-hidden"
                    >
                      <div className="mt-3.5 pt-3.5 border-t fazer-hairline space-y-2 text-xs">
                        <div className="flex items-center justify-between p-2.5 rounded-xl bg-muted/40 border border-border/40">
                          <span className="text-muted-foreground">Campaign Program</span>
                          <span className="font-semibold text-foreground text-right">{reward.source}</span>
                        </div>
                        <div className="flex items-center justify-between p-2.5 rounded-xl bg-muted/40 border border-border/40">
                          <span className="text-muted-foreground">Earning Vault</span>
                          <span className="font-semibold text-foreground">{reward.vaultName}</span>
                        </div>
                        <div className="flex items-center justify-between p-2.5 rounded-xl bg-muted/40 border border-border/40">
                          <span className="text-muted-foreground">Network</span>
                          <div className="flex items-center gap-1.5 font-semibold text-foreground">
                            <Image
                              src={isMainnet ? "/brand/base.svg" : "/brand/arc-network.svg"}
                              alt={isMainnet ? "Base" : "Arc"}
                              width={14}
                              height={14}
                              className="size-3.5 rounded-full"
                            />
                            <span>{isMainnet ? "Base" : "Arc Testnet"}</span>
                          </div>
                        </div>
                      </div>
                    </motion.div>
                  ) : null}
                </AnimatePresence>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
