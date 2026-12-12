"use client";

import { AnimatePresence, motion } from "motion/react";
import { Check, ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";

/**
 * Compact value pill (`Everyone ⌄`) that opens a small Fazer-curved menu. Portaled to the body so it
 * is never clipped by a wizard sheet's overflow; closes on outside click, Escape or selection.
 */
export function ChoicePill({
  value,
  options,
  onSelect,
  disabled,
  ariaLabel,
}: {
  value: string;
  options: { value: string; label: string }[];
  onSelect: (value: string) => void;
  disabled?: boolean;
  ariaLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);

  const openMenu = () => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (rect) setPos({ top: rect.bottom + 6, right: Math.max(8, window.innerWidth - rect.right) });
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node) && !buttonRef.current?.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const label = options.find((o) => o.value === value)?.label ?? value;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => (open ? setOpen(false) : openMenu())}
        className="flex shrink-0 items-center gap-1.5 rounded-full border border-border/60 bg-muted/50 px-3 py-1.5 text-[12.5px] font-semibold text-foreground transition-colors hover:bg-muted disabled:opacity-50 dark:border-white/10 dark:bg-white/[0.06] cursor-pointer select-none"
      >
        {label}
        <ChevronDown className={cn("size-3.5 text-muted-foreground transition-transform", open && "rotate-180")} />
      </button>
      {typeof document !== "undefined"
        ? createPortal(
            <AnimatePresence>
              {open && pos ? (
                <motion.div
                  ref={menuRef}
                  role="listbox"
                  aria-label={ariaLabel}
                  initial={{ opacity: 0, scale: 0.95, y: -4 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.95, y: -4 }}
                  transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
                  style={{ top: pos.top, right: pos.right }}
                  className="fixed z-[9000] min-w-[140px] rounded-[18px] border border-border/80 bg-card p-1.5 shadow-[0_16px_40px_rgba(3,29,68,0.18),0_4px_14px_rgba(0,0,0,0.08)] dark:border-white/15"
                >
                  {options.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      role="option"
                      aria-selected={option.value === value}
                      onClick={() => {
                        setOpen(false);
                        if (option.value !== value) onSelect(option.value);
                      }}
                      className={cn(
                        "flex w-full items-center justify-between gap-6 rounded-[13px] px-3 py-2 text-left text-[13px] font-medium transition-colors cursor-pointer",
                        option.value === value ? "text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                      )}
                    >
                      {option.label}
                      {option.value === value ? <Check className="size-3.5 shrink-0 text-primary" /> : null}
                    </button>
                  ))}
                </motion.div>
              ) : null}
            </AnimatePresence>,
            document.body,
          )
        : null}
    </>
  );
}
