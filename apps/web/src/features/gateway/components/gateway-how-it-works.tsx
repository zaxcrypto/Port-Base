"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import { motion, AnimatePresence } from "motion/react";
import { Wallet, ArrowRight, ChevronDown, ChevronRight, HelpCircle } from "lucide-react";
import { DrawerPortal } from "@/components/drawer-shell";
import { cn } from "@/lib/utils";

const STEP_1_CHAINS = [
  { name: "Arc", icon: "/brand/arc.svg" },
  { name: "Base", icon: "/brand/base.svg" },
];

const STEP_2_CHAINS = [
  { name: "Arc", icon: "/brand/arc.svg" },
  { name: "Polygon", icon: "/brand/polygon.svg" },
];

/**
 * Clean 4-phase choreography per step (5.0s total):
 * 0 (0.0s - 0.55s): Unselected white button + initial chain (Arc)
 * 1 (0.55s - 1.3s): Button taps & turns Fazer theme active color
 * 2 (1.3s - 2.3s): Chain switches once cleanly (Arc -> Base / Arc -> Polygon) and locks
 * 3 (2.3s - 4.3s): Single USDC -> pill glides all the way from left node to right node
 */
type AnimPhase = 0 | 1 | 2 | 3;

export function GatewayHowItWorksDrawer({
  isOpen,
  onClose,
}: {
  isOpen: boolean;
  onClose: () => void;
}) {
  const [step, setStep] = useState<1 | 2>(1);
  const [phase, setPhase] = useState<AnimPhase>(0);
  const [chainIdx, setChainIdx] = useState(0);
  const [runId, setRunId] = useState(0);

  // Single deterministic choreography loop whenever drawer is open or step changes
  useEffect(() => {
    if (!isOpen) return;

    const t0 = setTimeout(() => {
      setPhase(0);
      setChainIdx(0);
      setRunId((r) => r + 1);
    }, 0);
    const t1 = setTimeout(() => setPhase(1), 550);
    const t2 = setTimeout(() => {
      setPhase(2);
      setChainIdx(1);
    }, 1300);
    const t3 = setTimeout(() => setPhase(3), 2300);
    const tNext = setTimeout(() => {
      setPhase(0);
      setChainIdx(0);
      setStep((prev) => (prev === 1 ? 2 : 1));
    }, 5000);

    return () => {
      clearTimeout(t0);
      clearTimeout(t1);
      clearTimeout(t2);
      clearTimeout(t3);
      clearTimeout(tNext);
    };
  }, [step, isOpen]);

  const handleClose = () => {
    setStep(1);
    setPhase(0);
    setChainIdx(0);
    onClose();
  };

  const currentChain =
    step === 1
      ? STEP_1_CHAINS[chainIdx % STEP_1_CHAINS.length]
      : STEP_2_CHAINS[chainIdx % STEP_2_CHAINS.length];

  const isButtonActive = phase >= 1;
  const isSending = phase === 3;

  return (
    <DrawerPortal isOpen={isOpen} onClose={handleClose} zIndex="z-50">
      <motion.div
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
        onClick={(e) => e.stopPropagation()}
        className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col max-h-[85dvh] select-none transform-gpu"
      >
        {/* Top Drag Handle */}
        <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />

        {/* 3-Column Header: [ How it works ]  [ Step 1 · Deposit ]  [ Learn More > ] */}
        <div className="grid grid-cols-3 items-center px-5 pt-3.5 pb-3 border-b border-border/50">
          <span className="text-[12.5px] font-medium text-muted-foreground tracking-tight text-left">
            How it works
          </span>
          <span className="text-[13.5px] font-bold text-foreground tracking-tight text-center whitespace-nowrap">
            {step === 1 ? "Step 1 · Deposit" : "Step 2 · Mint"}
          </span>
          <a
            href="https://developers.circle.com/gateway"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center justify-end gap-0.5 text-[12.5px] font-medium text-muted-foreground hover:text-foreground transition-colors whitespace-nowrap"
          >
            <span>Learn More</span>
            <ChevronRight className="size-3.5" />
          </a>
        </div>

        {/* Animated Slide Stage */}
        <div className="px-5 pt-4 pb-7">
          <AnimatePresence mode="wait">
            <motion.div
              key={`how-step-${step}`}
              initial={{ opacity: 0, x: 24 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -24 }}
              transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
              className="space-y-3.5"
            >
              {/* Visual Stage Card */}
              <div className="rounded-2xl bg-muted/45 dark:bg-white/[0.03] border border-border/50 px-4 py-4 space-y-4">
                {/* Mini UI Action Bar: Starts white -> taps & turns theme color */}
                <div className="flex items-center justify-center gap-2">
                  <motion.div
                    animate={
                      phase === 1
                        ? { scale: [1, 0.93, 1.02] }
                        : { scale: isButtonActive ? 1.02 : 1 }
                    }
                    transition={{ duration: 0.3, ease: "easeOut" }}
                    className={cn(
                      "inline-flex items-center justify-center w-[96px] h-8 rounded-full text-[12px] font-semibold border transition-all duration-300 shrink-0",
                      isButtonActive
                        ? "bg-theme-btn text-white border-transparent shadow-sm"
                        : "bg-background text-foreground border-border/80 shadow-2xs"
                    )}
                  >
                    <span>{step === 1 ? "Deposit" : "Mint"}</span>
                  </motion.div>

                  <div className="inline-flex items-center justify-between gap-1.5 w-[118px] h-8 px-3 rounded-full bg-background border border-border/80 text-[11.5px] font-semibold text-foreground shadow-2xs shrink-0">
                    <span className="inline-flex items-center gap-1.5 min-w-0">
                      <Image
                        src={currentChain.icon}
                        alt={currentChain.name}
                        width={14}
                        height={14}
                        className="size-3.5 rounded-full shrink-0"
                      />
                      <span className="truncate">{currentChain.name}</span>
                    </span>
                    <ChevronDown className="size-3 text-muted-foreground shrink-0" />
                  </div>
                </div>

                {/* 3-Column Visual Flow: Source -> Full-Track USDC Glide -> Destination */}
                <div className="flex items-center justify-between gap-2 pt-1">
                  {/* Left Node */}
                  {step === 1 ? (
                    <div className="flex flex-col items-center gap-1.5 w-18 shrink-0">
                      <div className="relative size-12 rounded-2xl bg-background border border-border/80 shadow-2xs flex items-center justify-center">
                        <AnimatePresence mode="wait" initial={false}>
                          <motion.div
                            key={`s1-${currentChain.name}`}
                            initial={{ opacity: 0, scale: 0.82 }}
                            animate={{ opacity: 1, scale: 1 }}
                            exit={{ opacity: 0, scale: 0.82 }}
                            transition={{ duration: 0.22 }}
                          >
                            <Image
                              src={currentChain.icon}
                              alt={currentChain.name}
                              width={28}
                              height={28}
                              className="size-7 rounded-full"
                            />
                          </motion.div>
                        </AnimatePresence>
                      </div>
                      <span className="text-[11.5px] font-semibold text-foreground truncate max-w-full">
                        {currentChain.name}
                      </span>
                    </div>
                  ) : (
                    <div className="flex flex-col items-center gap-1.5 w-18 shrink-0">
                      <div className="size-12 rounded-2xl bg-background border border-border/80 shadow-2xs flex items-center justify-center">
                        <Wallet className="size-5 text-foreground stroke-[2]" />
                      </div>
                      <span className="text-[11.5px] font-semibold text-foreground">
                        Gateway
                      </span>
                    </div>
                  )}

                  {/* Center Track: Glides all the way from left edge (0%) to right edge (100% - pill width) */}
                  <div className="relative flex-1 flex items-center h-10 overflow-hidden">
                    <div className="w-full h-[1.5px] bg-border rounded-full" />
                    {isSending ? (
                      <motion.div
                        key={`single-send-${step}-${runId}`}
                        initial={{ left: "0%", x: "0%", opacity: 0, scale: 0.92 }}
                        animate={{
                          left: ["0%", "50%", "100%"],
                          x: ["0%", "-50%", "-100%"],
                          opacity: [0, 1, 1, 0],
                          scale: [0.92, 1.04, 0.92],
                        }}
                        transition={{
                          duration: 1.9,
                          times: [0, 0.15, 0.85, 1],
                          ease: "easeInOut",
                        }}
                        className="absolute top-1/2 -translate-y-1/2 flex items-center gap-1 px-2.5 py-1 rounded-full bg-background border border-border/90 shadow-xs whitespace-nowrap"
                      >
                        <Image
                          src="/brand/usdc-token.svg"
                          alt="USDC"
                          width={18}
                          height={18}
                          className="size-4.5 rounded-full shrink-0"
                        />
                        <span className="text-[10.5px] font-bold text-foreground">USDC</span>
                        <ArrowRight className="size-3 text-muted-foreground shrink-0" />
                      </motion.div>
                    ) : null}
                  </div>

                  {/* Right Node */}
                  {step === 1 ? (
                    <div className="flex flex-col items-center gap-1.5 w-18 shrink-0">
                      <motion.div
                        animate={isSending ? { scale: [1, 1, 1.08, 1] } : { scale: 1 }}
                        transition={{ duration: 1.9, ease: "easeOut" }}
                        className="size-12 rounded-2xl bg-background border border-border/80 shadow-2xs flex items-center justify-center"
                      >
                        <Wallet className="size-5 text-foreground stroke-[2]" />
                      </motion.div>
                      <span className="text-[11.5px] font-semibold text-foreground">
                        Gateway
                      </span>
                    </div>
                  ) : (
                    <div className="flex flex-col items-center gap-1.5 w-18 shrink-0">
                      <motion.div
                        animate={isSending ? { scale: [1, 1, 1.08, 1] } : { scale: 1 }}
                        transition={{ duration: 1.9, ease: "easeOut" }}
                        className="relative size-12 rounded-2xl bg-background border border-border/80 shadow-2xs flex items-center justify-center"
                      >
                        <AnimatePresence mode="wait" initial={false}>
                          <motion.div
                            key={`s2-${currentChain.name}`}
                            initial={{ opacity: 0, scale: 0.82 }}
                            animate={{ opacity: 1, scale: 1 }}
                            exit={{ opacity: 0, scale: 0.82 }}
                            transition={{ duration: 0.22 }}
                          >
                            <Image
                              src={currentChain.icon}
                              alt={currentChain.name}
                              width={28}
                              height={28}
                              className="size-7 rounded-full"
                            />
                          </motion.div>
                        </AnimatePresence>
                      </motion.div>
                      <span className="text-[11.5px] font-semibold text-foreground truncate max-w-full">
                        {currentChain.name}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {/* Minimal Single-Line Caption */}
              <p className="text-center text-[12.5px] font-medium text-muted-foreground">
                {step === 1
                  ? "Deposit USDC from any chain into your Gateway wallet"
                  : "Mint from Gateway to any chain you select"}
              </p>
            </motion.div>
          </AnimatePresence>

          {/* Bottom Pagination Pills */}
          <div className="flex items-center justify-center gap-1.5 pt-3.5">
            {([1, 2] as const).map((s) => (
              <button
                key={s}
                type="button"
                aria-label={`Step ${s}`}
                onClick={() => {
                  setPhase(0);
                  setChainIdx(0);
                  setStep(s);
                }}
                className={cn(
                  "h-1 rounded-full transition-all duration-300 cursor-pointer",
                  step === s
                    ? "w-4 bg-foreground dark:bg-white"
                    : "w-1.5 bg-muted-foreground/30 hover:bg-muted-foreground/50"
                )}
              />
            ))}
          </div>
        </div>
      </motion.div>
    </DrawerPortal>
  );
}

/**
 * Header trigger for the Circle Gateway "How it works" drawer.
 * - Mobile: Circular `?` icon mirroring the header back button.
 * - Desktop: Clean subtle pill with `?` icon and "How it works" label.
 */
export function GatewayHowItWorksTrigger() {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        aria-label="How Circle Gateway works"
        className="size-9 sm:size-10 rounded-full bg-white/12 hover:bg-white/22 active:scale-95 text-white flex items-center justify-center transition-all cursor-pointer backdrop-blur-xs shadow-xs shrink-0 xl:size-auto xl:h-8 xl:px-3 xl:bg-card xl:hover:bg-muted/70 xl:border xl:border-border/80 xl:text-muted-foreground xl:hover:text-foreground xl:shadow-2xs xl:backdrop-blur-none xl:gap-1.5"
      >
        <HelpCircle className="size-4.5 xl:size-3.5 shrink-0" />
        <span className="hidden xl:inline text-[12px] font-medium whitespace-nowrap">
          How it works
        </span>
      </button>

      <GatewayHowItWorksDrawer
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
      />
    </>
  );
}
