"use client";

import { motion } from "motion/react";
import { useId } from "react";
import { useReducedMotion } from "@/lib/use-reduced-motion";
import { cn } from "@/lib/utils";

export interface GlassTabItem<T extends string> {
  key: T;
  label: string;
  count?: number;
}

interface GlassTabsProps<T extends string> {
  tabs: GlassTabItem<T>[];
  active: T;
  onChange?: (key: T) => void;
  className?: string;
  /** Stretch the container edge to edge; otherwise it hugs its tabs on >=sm. */
  fullWidth?: boolean;
  ariaLabel?: string;
  /** Optional control rendered inside the frosted track after the last tab (e.g. a + action). */
  trailing?: React.ReactNode;
  /** Keep the track edge-to-edge with evenly spread tabs at every width (mobile-style fluid layout). */
  fluid?: boolean;
}

/**
 * Fazer's liquid-glass pill tabs: a frosted track, a sliding active pill and
 * optional count badges. Shared by the wallet tabs, the portfolio drawer tabs
 * and the Vaults tab nav so every filter row animates and reads identically.
 */
export function GlassTabs<T extends string>({
  tabs,
  active,
  onChange,
  className,
  fullWidth = true,
  ariaLabel,
  trailing,
  fluid = false,
}: GlassTabsProps<T>) {
  const layoutId = useId();
  const reducedMotion = useReducedMotion();
  return (
    <div
      className={cn("flex items-center justify-start py-1 shrink-0 select-none", className)}
      role="tablist"
      aria-label={ariaLabel}
    >
      <div
        className={cn(
          "flex items-center justify-between gap-0.5 p-1 rounded-full border border-border/60 bg-muted/80 backdrop-blur-md max-w-full overflow-x-auto no-scrollbar",
          "shadow-[inset_0_1px_0_rgba(255,255,255,0.55)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]",
          fluid ? "w-full" : fullWidth ? "w-full sm:w-auto sm:inline-flex" : "inline-flex",
        )}
      >
        {tabs.map((tab) => {
          const isSelected = active === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={isSelected}
              onClick={() => onChange?.(tab.key)}
              className={cn(
                "relative justify-center shrink-0 px-2 sm:px-3.5 py-1.5 rounded-full text-[11.5px] sm:text-xs font-semibold transition-colors cursor-pointer select-none whitespace-nowrap flex items-center gap-1 sm:gap-1.5",
                fluid ? "flex-1" : "flex-1 sm:flex-initial",
                "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                isSelected ? "text-foreground font-bold" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {isSelected ? (
                <motion.div
                  layoutId={layoutId}
                  className="absolute inset-0 rounded-full bg-card shadow-xs border border-border/80 dark:bg-gradient-to-b dark:from-white/[0.09] dark:via-white/[0.05] dark:to-white/[0.02] dark:border-white/[0.1] dark:shadow-[inset_0_1px_0.5px_rgba(255,255,255,0.1),0_2px_6px_rgba(0,0,0,0.25)] shadow-[inset_0_1px_0_rgba(255,255,255,0.9),0_1px_2px_rgba(13,16,23,0.06)]"
                  transition={
                    reducedMotion
                      ? { duration: 0 }
                      : { type: "spring", stiffness: 450, damping: 35 }
                  }
                />
              ) : null}
              <span className="relative z-10">{tab.label}</span>
              {typeof tab.count === "number" ? (
                <span
                  className={cn(
                    "relative z-10 size-3.5 sm:size-4 rounded-full text-[9.5px] sm:text-[10px] flex items-center justify-center font-bold",
                    isSelected
                      ? "bg-foreground/10 text-foreground"
                      : "bg-muted-foreground/20 text-muted-foreground",
                  )}
                >
                  {tab.count}
                </span>
              ) : null}
            </button>
          );
        })}
        {trailing ? (
          <div className="flex items-center shrink-0 pl-0.5">
            {trailing}
          </div>
        ) : null}
      </div>
    </div>
  );
}
