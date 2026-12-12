"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ArrowLeftRight, Landmark, ShieldCheck, MessageSquare } from "lucide-react";
import { CctpBridgeDrawer } from "@/components/cctp-bridge-drawer";
import { SwapDrawer } from "@/components/swap-drawer";
import { useNavTransition } from "@/components/nav-transition-context";
import { useBridge } from "@/lib/bridge-context";
import { useAuthGate } from "@/lib/use-auth-gate";
import { useNetworkMode } from "@/lib/network-mode-client";
import { cn } from "@/lib/utils";

type FeatureKey = "cctp" | "gateway" | "swap" | "vault" | "chat";

interface FeatureConfig {
  key: FeatureKey;
  label: string;
  icon: typeof ArrowLeftRight;
}

const FEATURES: FeatureConfig[] = [
  {
    key: "cctp",
    label: "CCTP Bridge",
    icon: ArrowLeftRight,
  },
  {
    key: "gateway",
    label: "Gateway",
    icon: Landmark,
  },
  {
    key: "vault",
    label: "Vault",
    icon: ShieldCheck,
  },
  {
    key: "chat",
    label: "Chat",
    icon: MessageSquare,
  },
];

/** Base Mainnet: Swap replaces the testnet-only CCTP Bridge and Gateway shortcuts. */
const MAINNET_FEATURES: FeatureConfig[] = [
  { key: "swap", label: "Swap", icon: ArrowLeftRight },
  { key: "vault", label: "Vault", icon: ShieldCheck },
  { key: "chat", label: "Chat", icon: MessageSquare },
];

export function WalletFeatureShortcuts() {
  const [networkMode] = useNetworkMode();
  const features = networkMode === "mainnet" ? MAINNET_FEATURES : FEATURES;
  const [isSwapDrawerOpen, setIsSwapDrawerOpen] = useState(false);
  const router = useRouter();
  const { startTransition } = useNavTransition();
  const { isBridgeDrawerOpen, setIsBridgeDrawerOpen } = useBridge();

  const { gate } = useAuthGate();

  const handleFeatureClick = (feature: FeatureConfig) => {
    if (feature.key === "swap") {
      gate(() => setIsSwapDrawerOpen(true));
    } else if (feature.key === "cctp") {
      // The bridge drawer is account-only: signed out goes to sign-in, never opens.
      gate(() => setIsBridgeDrawerOpen(true));
    } else {
      const href = feature.key === "vault" ? "/vaults" : feature.key === "gateway" ? "/gateway" : "/chat";
      startTransition(href);
      router.push(href);
    }
  };

  return (
    <>
      {/* 4 Feature Shortcuts on mobile & tablet; completely hidden on desktop where sidebar Quick Actions exist */}
      <div className="xl:hidden relative w-full pt-3 pb-2 px-4 sm:px-6 md:px-8 transition-colors">
        <div className={cn("grid gap-2 sm:gap-4 md:gap-6", features.length === 3 ? "grid-cols-3" : "grid-cols-4")}>
          {features.map((feature) => {
            const Icon = feature.icon;
            return (
              <button
                key={feature.key}
                type="button"
                onClick={() => handleFeatureClick(feature)}
                className="group flex flex-col items-center text-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/20 rounded-2xl p-1 select-none"
              >
                {/* Clean tactile card container */}
                <div
                  className={cn(
                    "relative size-[54px] sm:size-[58px] rounded-[18px] sm:rounded-[20px] grid place-items-center transition-all duration-300 ease-out overflow-hidden select-none",
                    "bg-card border border-border/80 dark:border-white/15",
                    "shadow-none",
                    "group-hover:scale-105 group-hover:bg-muted/40",
                    "group-active:scale-95 group-active:duration-100"
                  )}
                >
                  {/* Subtle top specular sheen */}
                  <div
                    className="pointer-events-none absolute inset-x-1.5 top-1 h-[42%] rounded-t-[14px] sm:rounded-t-[16px] bg-gradient-to-b from-white/70 via-white/20 to-transparent dark:from-white/20 dark:via-white/5 dark:to-transparent"
                    aria-hidden="true"
                  />

                  {/* Icon */}
                  <Icon className="relative z-10 size-[23px] sm:size-[25px] stroke-[2.2] text-foreground transition-all duration-300 group-hover:scale-110" />
                </div>
                <span className="mt-1.5 text-[12px] sm:text-[13px] font-semibold text-foreground/90 tracking-tight leading-tight line-clamp-1 group-hover:text-foreground transition-colors">
                  {feature.label}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Dedicated Interactive CCTP Bridge Drawer with Persistent Transaction State */}
      <SwapDrawer isOpen={isSwapDrawerOpen} onClose={() => setIsSwapDrawerOpen(false)} />

      <CctpBridgeDrawer
        isOpen={isBridgeDrawerOpen}
        onClose={() => setIsBridgeDrawerOpen(false)}
      />
    </>
  );
}

