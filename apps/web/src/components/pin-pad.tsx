"use client";

import { Delete, Loader2 } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useRef } from "react";
import { PIN_LENGTH } from "@/lib/pin-rules";
import { cn } from "@/lib/utils";

/** Pure reducer for 6-digit PIN keypad input. */
export function applyPinKey(current: string, key: string): string {
  if (key === "backspace" || key === "Backspace") {
    return current.slice(0, -1);
  }
  if (key.length !== 1 || key < "0" || key > "9") {
    return current;
  }
  if (current.length >= PIN_LENGTH) return current;
  return `${current}${key}`;
}

/**
 * Pure dot-state reducer: dots reflect ONLY digits actually typed (`filled`). An error paints
 * filled dots destructive - an empty PIN never shows six red dots frozen on screen, only the
 * shake + the inline message.
 */
export function pinDotClass(error: string | null, filled: boolean): string {
  return error && filled
    ? "bg-destructive scale-100"
    : filled
      ? "bg-foreground scale-110"
      : "bg-muted-foreground/25 dark:bg-white/20 scale-100";
}

const PIN_KEYS: readonly { label: string; value: string }[] = [
  { label: "1", value: "1" },
  { label: "2", value: "2" },
  { label: "3", value: "3" },
  { label: "4", value: "4" },
  { label: "5", value: "5" },
  { label: "6", value: "6" },
  { label: "7", value: "7" },
  { label: "8", value: "8" },
  { label: "9", value: "9" },
  { label: "", value: "empty" },
  { label: "0", value: "0" },
  { label: "delete", value: "backspace" },
];

export interface PinPadProps {
  value: string;
  onChange: (next: string) => void;
  /** Fires automatically when the 6th digit is entered. */
  onComplete?: (pin: string) => void;
  /** Fires when Escape is pressed on a physical keyboard. */
  onEscape?: () => void;
  error?: string | null;
  /** Inline compact status shown in the reserved message row while verifying. */
  busyLabel?: string | null;
  disabled?: boolean;
  /** Listen for physical keyboard digits (0-9), Backspace, and Escape (default true). */
  keyboardActive?: boolean;
  compact?: boolean;
  /** When true, dots and error stay at the top while keys pin to the bottom of a flex column. */
  split?: boolean;
  className?: string;
}

/**
 * Reusable 6-digit Payment PIN entry component:
 * - 6 dot indicators (with subtle shake on error)
 * - Clean custom on-screen numpad matching Fazer's Bridge/Send NumericKeypad
 * - Full desktop keyboard support (`0-9`, `Backspace`, `Escape`)
 * - Auto-fires `onComplete(pin)` as soon as the 6th digit is entered
 */
export function PinPad({
  value,
  onChange,
  onComplete,
  onEscape,
  error = null,
  busyLabel = null,
  disabled = false,
  keyboardActive = true,
  compact = false,
  split = false,
  className,
}: PinPadProps) {
  const valueRef = useRef(value);
  const onChangeRef = useRef(onChange);
  const onCompleteRef = useRef(onComplete);
  const onEscapeRef = useRef(onEscape);
  const lastCompletedRef = useRef<string | null>(null);

  useEffect(() => {
    valueRef.current = value;
    onChangeRef.current = onChange;
    onCompleteRef.current = onComplete;
    onEscapeRef.current = onEscape;
    if (value.length < PIN_LENGTH) {
      lastCompletedRef.current = null;
    }
  });

  const handleKey = (key: string) => {
    if (disabled) return;
    const next = applyPinKey(valueRef.current, key);
    if (next === valueRef.current) return;
    onChangeRef.current(next);
    if (next.length === PIN_LENGTH && lastCompletedRef.current !== next) {
      lastCompletedRef.current = next;
      onCompleteRef.current?.(next);
    }
  };

  useEffect(() => {
    if (!keyboardActive) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return;
      }

      // Disabled only blocks PIN editing. Escape still reaches the parent's cancel handler so a
      // verification in flight remains cancellable from a physical keyboard.
      if (disabled) {
        if (e.key === "Escape") onEscapeRef.current?.();
        return;
      }

      if (e.key >= "0" && e.key <= "9") {
        e.preventDefault();
        const next = applyPinKey(valueRef.current, e.key);
        if (next !== valueRef.current) {
          onChangeRef.current(next);
          if (next.length === PIN_LENGTH && lastCompletedRef.current !== next) {
            lastCompletedRef.current = next;
            onCompleteRef.current?.(next);
          }
        }
      } else if (e.key === "Backspace") {
        e.preventDefault();
        onChangeRef.current(applyPinKey(valueRef.current, "backspace"));
      } else if (e.key === "Escape") {
        onEscapeRef.current?.();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [keyboardActive, disabled]);

  return (
    <div data-pin-pad="" className={cn("w-full max-w-[300px] mx-auto select-none", split && "flex flex-col", className)}>
      {/* 6 Dot Indicators */}
      <motion.div
        key={error ? `err-${error}` : "ok"}
        initial={error ? { x: -6 } : false}
        animate={error ? { x: [0, -6, 6, -4, 4, 0] } : { x: 0 }}
        transition={{ duration: 0.28 }}
        role="group"
        aria-label={`6-digit PIN, ${value.length} of ${PIN_LENGTH} digits entered`}
        className={cn("flex items-center justify-center gap-3.5", compact ? "py-3" : "py-4")}
      >
        {Array.from({ length: PIN_LENGTH }).map((_, idx) => {
          const filled = idx < value.length;
          return (
            <span
              key={idx}
              aria-hidden="true"
              className={cn(
                "size-3.5 rounded-full transition-all duration-150",
                pinDotClass(error, filled),
              )}
            />
          );
        })}
      </motion.div>

      {/* Crisp inline error / verifying status (reserves clean space without layout jump) */}
      <div className="min-h-[22px] mb-2 flex items-center justify-center px-2">
        {busyLabel ? (
          <p role="status" className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin text-primary shrink-0" aria-hidden="true" />
            <span>{busyLabel}</span>
          </p>
        ) : error ? (
          <p role="alert" className="text-[13px] font-medium text-destructive text-center text-pretty">
            {error}
          </p>
        ) : null}
      </div>

      {/* Custom On-Screen Numpad matching Bridge/Send NumericKeypad */}
      <div className={cn("grid grid-cols-3 gap-x-3", compact ? "gap-y-1" : "gap-y-2", split && "mt-auto")}>
        {PIN_KEYS.map((k, idx) =>
          k.value === "empty" ? (
            <div key={`empty-${idx}`} aria-hidden="true" />
          ) : (
            <button
              key={k.label}
              type="button"
              disabled={disabled}
              onClick={() => handleKey(k.value)}
              aria-label={k.value === "backspace" ? "Backspace" : k.label}
              className={cn(
                "w-full rounded-full flex items-center justify-center font-medium tabular-nums text-foreground hover:bg-muted/60 dark:hover:bg-accent active:scale-95 active:bg-muted dark:active:bg-accent transition-all select-none",
                compact
                  ? "h-11 sm:h-12 text-[21px] sm:text-[23px]"
                  : "h-12 sm:h-13 text-[23px] sm:text-[25px]",
                disabled ? "opacity-40 cursor-not-allowed" : "cursor-pointer",
              )}
            >
              {k.value === "backspace" ? (
                <Delete className="size-5 sm:size-6 text-foreground stroke-[1.5]" />
              ) : (
                <span>{k.label}</span>
              )}
            </button>
          ),
        )}
      </div>
    </div>
  );
}
