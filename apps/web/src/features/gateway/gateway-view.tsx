"use client";

import { Suspense, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { motion, AnimatePresence } from "motion/react";
import { GatewayBalanceCard } from "./components/gateway-balance-card";
import { GatewayDepositForm } from "./components/gateway-deposit-form";
import { GatewayClaimForm } from "./components/gateway-claim-form";
import { GatewayHistoryList } from "./components/gateway-history-list";
import { cn } from "@/lib/utils";

type GatewayTab = "claim" | "deposit" | "history";

function GatewayViewContent({ isDrawer = false }: { isDrawer?: boolean }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const historyRequested = searchParams.get("tab") === "history";
  // Default is null so neither Deposit nor Claim is pre-selected initially
  const [activeTab, setActiveTab] = useState<GatewayTab | null>(null);
  const [handledSearchParams, setHandledSearchParams] = useState<typeof searchParams | null>(null);
  const displayedTab = historyRequested && handledSearchParams !== searchParams ? "history" : activeTab;
  const [prefilledMintAmount, setPrefilledMintAmount] = useState<string | null>(null);
  const [prefilledMintToken, setPrefilledMintToken] = useState<"USDC" | "EURC" | null>(null);
  const activeSectionRef = useRef<HTMLDivElement>(null);

  const consumeRequestedTab = () => {
    setHandledSearchParams(searchParams);
    if (!isDrawer && historyRequested) router.replace("/gateway", { scroll: false });
  };

  const handleTabClick = (tabId: GatewayTab) => {
    consumeRequestedTab();
    // If clicking the active tab again, unselect/toggle it off (null)
    const next = displayedTab === tabId ? null : tabId;
    if (next && displayedTab !== null) {
      const scroller = activeSectionRef.current?.closest(".overflow-y-auto");
      if (scroller && scroller.scrollTop > 8) {
        scroller.scrollTo({ top: 0, behavior: "smooth" });
      }
    }
    setActiveTab(next);
  };

  const handleMintOnAnotherChain = (amount: string, token: "USDC" | "EURC") => {
    consumeRequestedTab();
    setPrefilledMintAmount(amount);
    setPrefilledMintToken(token);
    setActiveTab("claim");
    setTimeout(() => {
      activeSectionRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "nearest",
      });
    }, 120);
  };

  return (
    <div className={cn("w-full space-y-4 select-none", !isDrawer && "max-w-lg mx-auto")}>
      {/* 1. Standalone Gateway Balance Box containing Balances & 3 Action Buttons */}
      <GatewayBalanceCard activeTab={displayedTab} onTabChange={handleTabClick} />

      {/* 2. Active View Section (Opens only when an option is selected) */}
      <div ref={activeSectionRef} className="scroll-mt-6">
        <AnimatePresence mode="wait">
          {displayedTab === "claim" ? (
            <motion.div
              key="gateway-claim"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.14, ease: "easeOut" }}
            >
              <GatewayClaimForm
                isDrawer={isDrawer}
                initialAmount={prefilledMintAmount}
                initialToken={prefilledMintToken}
              />
            </motion.div>
          ) : displayedTab === "deposit" ? (
            <motion.div
              key="gateway-deposit"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.14, ease: "easeOut" }}
            >
              <GatewayDepositForm
                isDrawer={isDrawer}
                onMintOnAnotherChain={handleMintOnAnotherChain}
              />
            </motion.div>
          ) : displayedTab === "history" ? (
            <motion.div
              key="gateway-history"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.14, ease: "easeOut" }}
            >
              <GatewayHistoryList />
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    </div>
  );
}

export function GatewayView(props: { isDrawer?: boolean }) {
  return (
    <Suspense fallback={null}>
      <GatewayViewContent {...props} />
    </Suspense>
  );
}
