"use client";

import { motion } from "motion/react";
import { ArcNetworkIcon } from "@/components/network";
import { AssetTokenIcon } from "@/components/asset-token-icon";
import { useReducedMotion } from "@/lib/use-reduced-motion";

const R = 50;

/** A coin held in a ring: money waiting in escrow on Arc. The ring closes once, as the page opens. */
export function EscrowRing({ symbol = "USDC" }: { symbol?: string }) {
  const reduce = useReducedMotion();
  return (
    <span aria-hidden="true" className="relative grid size-28 place-items-center">
      <svg viewBox="0 0 112 112" className="absolute inset-0 -rotate-90">
        <circle cx="56" cy="56" r={R} fill="none" strokeWidth="4" className="stroke-muted" />
        <motion.circle
          cx="56"
          cy="56"
          r={R}
          fill="none"
          strokeWidth="4"
          strokeLinecap="round"
          className="stroke-primary"
          initial={{ pathLength: reduce ? 1 : 0 }}
          animate={{ pathLength: 1 }}
          transition={{ duration: 1.4, ease: [0.16, 1, 0.3, 1], delay: 0.15 }}
        />
      </svg>
      <span className="grid size-[76px] place-items-center rounded-full bg-muted/70 overflow-hidden">
        <AssetTokenIcon symbol={symbol} size={44} />
      </span>
      <span className="absolute right-1.5 bottom-1.5 rounded-full ring-4 ring-card">
        <ArcNetworkIcon size={24} />
      </span>
    </span>
  );
}
