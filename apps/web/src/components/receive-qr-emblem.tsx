"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { useReducedMotion } from "@/lib/use-reduced-motion";
import { FazerMark } from "@/components/wordmark";
import { tokenizedStockIcon } from "@/lib/tokenized-stock-icons";
import { TIER1_SYMBOLS } from "@/lib/tokenized-stock-catalog";

// The rotation shows the primary (default-enabled) stocks - catalog-driven local icons for
// every live B20 contract, never the seed-era hardcoded list.
const PRIMARY_ROTATION = [...TIER1_SYMBOLS]
  .map((symbol) => ({ symbol, icon: tokenizedStockIcon(symbol) }))
  .filter((entry): entry is { symbol: string; icon: string } => entry.icon !== null);

const EMBLEM_COUNT = 2 + PRIMARY_ROTATION.length;

function FazerEmblem() {
  return (
    <div className="size-full bg-theme-badge p-2 flex items-center justify-center">
      <FazerMark className="size-full text-white" />
    </div>
  );
}

function UsdcEmblem() {
  return (
    <Image
      src="/brand/usdc-token.svg"
      alt="USDC"
      width={40}
      height={40}
      unoptimized
      className="size-full rounded-full object-cover"
    />
  );
}

function StockEmblem({ index }: { index: number }) {
  const entry = PRIMARY_ROTATION[index];
  return (
    <Image
      src={entry.icon}
      alt={entry.symbol}
      width={40}
      height={40}
      unoptimized
      className="size-full rounded-full object-cover"
    />
  );
}

export function ReceiveQrEmblem({ fixedIcon, fixedAlt }: { fixedIcon?: string | null; fixedAlt?: string }) {
  const prefersReducedMotion = useReducedMotion();
  const [index, setIndex] = useState(0);

  useEffect(() => {
    if (prefersReducedMotion || fixedIcon) return;
    const timer = setInterval(() => {
      setIndex((current) => (current + 1) % EMBLEM_COUNT);
    }, 1100);
    return () => clearInterval(timer);
  }, [prefersReducedMotion, fixedIcon]);

  const active = prefersReducedMotion ? 0 : index;

  // Swipe-to-receive pins the row's asset artwork in the QR centre instead of the cycling
  // brand rotation, so the code reads as belonging to the asset the user swiped.
  if (fixedIcon) {
    return (
      <div className="absolute inset-0 m-auto size-10 sm:size-11 rounded-full border-2 border-white shadow-lg overflow-hidden bg-white flex items-center justify-center">
        <Image
          src={fixedIcon}
          alt={fixedAlt ?? "Asset"}
          width={40}
          height={40}
          unoptimized
          className="size-full rounded-full object-cover"
        />
      </div>
    );
  }

  return (
    <div className="absolute inset-0 m-auto size-10 sm:size-11 rounded-full border-2 border-white shadow-lg overflow-hidden bg-white flex items-center justify-center [perspective:400px]">
      {prefersReducedMotion ? (
        <FazerEmblem />
      ) : (
        <AnimatePresence mode="wait">
          <motion.div
            key={active}
            initial={{ rotateY: -90, opacity: 0 }}
            animate={{ rotateY: 0, opacity: 1 }}
            exit={{ rotateY: 90, opacity: 0 }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            style={{ backfaceVisibility: "hidden" }}
            className="size-full"
          >
            {active === 0 ? <FazerEmblem /> : active === 1 ? <UsdcEmblem /> : <StockEmblem index={active - 2} />}
          </motion.div>
        </AnimatePresence>
      )}
    </div>
  );
}
