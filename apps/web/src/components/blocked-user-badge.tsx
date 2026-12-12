"use client";

import { useState } from "react";
import { UserX } from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { cn } from "@/lib/utils";

export interface BlockedUserBadgeProps {
  className?: string;
  size?: "sm" | "md";
}

/**
 * Premium Blocked User status badge.
 * Renders as a crisp red circle with a white UserX icon.
 * On mouse hover (desktop) or tap/click (mobile), it smoothly expands
 * to reveal the "Blocked user" text next to it.
 */
export function BlockedUserBadge({
  className,
  size = "md",
}: BlockedUserBadgeProps) {
  const [isOpen, setIsOpen] = useState(false);

  const circleSize = size === "sm" ? "size-4" : "size-4.5";
  const iconSize = size === "sm" ? "size-2.5" : "size-2.5";

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        setIsOpen((prev) => !prev);
      }}
      onMouseEnter={() => setIsOpen(true)}
      onMouseLeave={() => setIsOpen(false)}
      className={cn(
        "inline-flex items-center rounded-full p-0.5 transition-all cursor-pointer select-none shrink-0 align-middle",
        className
      )}
      title="Blocked user"
      aria-label="Blocked user"
    >
      {/* Red circle with white UserX icon */}
      <span
        className={cn(
          circleSize,
          "rounded-full bg-destructive text-white flex items-center justify-center shadow-xs shrink-0 ring-1 ring-card"
        )}
      >
        <UserX className={cn(iconSize, "stroke-[2.6]")} />
      </span>

      {/* Smooth text reveal next to the badge on hover or tap */}
      <AnimatePresence>
        {isOpen && (
          <motion.span
            initial={{ width: 0, opacity: 0, marginLeft: 0 }}
            animate={{ width: "auto", opacity: 1, marginLeft: 4 }}
            exit={{ width: 0, opacity: 0, marginLeft: 0 }}
            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            className="overflow-hidden text-[10.5px] font-bold text-destructive whitespace-nowrap leading-none tracking-tight"
          >
            Blocked user
          </motion.span>
        )}
      </AnimatePresence>
    </button>
  );
}

