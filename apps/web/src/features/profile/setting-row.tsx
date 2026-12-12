"use client";

import { AnimatePresence, motion } from "motion/react";
import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Fazer accordion row (Send flow "Payment Protection" pattern): one-line title + small chevron
 * toggles a 1-line explanation; the control on the right works independently of expansion.
 * The parent owns `open` so only one row per sheet is expanded at a time.
 */
export function SettingRow({
  title,
  explanation,
  control,
  open,
  onToggle,
}: {
  title: string;
  explanation: string;
  control: ReactNode;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="rounded-[18px] border border-border/70 bg-slate-50/70 dark:bg-secondary p-3 transition-all">
      <div className="flex items-center justify-between gap-2.5">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left cursor-pointer select-none group"
        >
          <span className="truncate text-[13.5px] font-semibold tracking-tight text-foreground">{title}</span>
          <ChevronDown
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground transition-transform duration-200",
              open && "rotate-180",
            )}
          />
        </button>
        {control}
      </div>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.18, ease: "easeOut" }}
            className="overflow-hidden"
          >
            <p className="mt-2 border-t fazer-hairline pt-2 text-[11.5px] leading-snug text-muted-foreground">
              {explanation}
            </p>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
