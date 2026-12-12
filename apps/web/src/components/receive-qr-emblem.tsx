"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { useReducedMotion } from "@/lib/use-reduced-motion";
import { FazerMark } from "@/components/wordmark";
import { TOKENIZED_STOCK_SEEDS as ALL_STOCK_SEEDS } from "@/lib/tokenized-stocks";

// Only assets with a live Base contract can actually be received.
const TOKENIZED_STOCK_SEEDS = ALL_STOCK_SEEDS.filter((seed) => seed.contractAddress !== null);

const EMBLEM_COUNT = 2 + TOKENIZED_STOCK_SEEDS.length;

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
  const seed = TOKENIZED_STOCK_SEEDS[index];
  return (
    <Image
      src={seed.icon}
      alt={seed.symbol}
      width={40}
      height={40}
      unoptimized
      className="size-full rounded-full object-cover"
    />
  );
}

export function ReceiveQrEmblem() {
  const prefersReducedMotion = useReducedMotion();
  const [index, setIndex] = useState(0);

  useEffect(() => {
    if (prefersReducedMotion) return;
    const timer = setInterval(() => {
      setIndex((current) => (current + 1) % EMBLEM_COUNT);
    }, 1100);
    return () => clearInterval(timer);
  }, [prefersReducedMotion]);

  const active = prefersReducedMotion ? 0 : index;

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
