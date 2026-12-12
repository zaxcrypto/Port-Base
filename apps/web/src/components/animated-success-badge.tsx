"use client";

import { motion } from "motion/react";
import { useReducedMotion } from "@/lib/use-reduced-motion";
import { cn } from "@/lib/utils";

/** Fixed-size crisp green success badge with a single one-shot entrance and checkmark draw. */
export function AnimatedSuccessBadge({
  className,
  size = "md",
}: {
  className?: string;
  size?: "sm" | "md" | "lg";
}) {
  const reduce = useReducedMotion();

  const outerSize =
    size === "lg"
      ? "size-24 sm:size-28"
      : size === "sm"
        ? "size-16 sm:size-18"
        : "size-20 sm:size-22";

  const innerSize =
    size === "lg"
      ? "size-16 sm:size-18"
      : size === "sm"
        ? "size-11 sm:size-12"
        : "size-14 sm:size-15";

  const checkSize = size === "lg" ? "size-9" : size === "sm" ? "size-6" : "size-8";

  return (
    <motion.div
      className={cn("relative grid shrink-0 select-none place-items-center", outerSize, className)}
      initial={reduce ? false : { opacity: 0, scale: 0.92 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
    >
      <div className={cn("grid place-items-center rounded-full bg-success/15", outerSize)}>
        <div className={cn("grid place-items-center rounded-full bg-success text-white", innerSize)}>
          <svg viewBox="0 0 24 24" className={checkSize} fill="none" aria-hidden="true">
            <motion.path
              d="M6 12.5l4 4 8-9"
              stroke="currentColor"
              strokeWidth="3"
              strokeLinecap="round"
              strokeLinejoin="round"
              initial={{ pathLength: reduce ? 1 : 0 }}
              animate={{ pathLength: 1 }}
              transition={{ duration: 0.32, delay: reduce ? 0 : 0.12, ease: "easeOut" }}
            />
          </svg>
        </div>
      </div>
    </motion.div>
  );
}
