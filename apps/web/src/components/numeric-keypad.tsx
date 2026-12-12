"use client";

import { Delete } from "lucide-react";
import { useEffect, useRef } from "react";
import { assetBalanceUnits, presetAmountForDecimals } from "@/lib/send-asset-options";
import { cn } from "@/lib/utils";

/**
 * Pure keypad reducer shared across Send, CCTP Bridge, and Gateway.
 * Enforces max 6 decimals (USDC standard), no duplicate decimals, and no leading "00".
 */
export function applyKeypadKey(current: string, key: string, maxDecimals = 6): string {
  if (key === "backspace" || key === "Backspace") {
    return current.slice(0, -1);
  }

  if (key === ".") {
    if (!current) return "0.";
    if (current.includes(".")) return current;
    return `${current}.`;
  }

  if (key.length !== 1 || key < "0" || key > "9") {
    return current;
  }

  if (current === "0") {
    return key === "0" ? "0" : key;
  }

  if (current.includes(".")) {
    const [, decimals] = current.split(".");
    if (decimals && decimals.length >= maxDecimals) return current;
  } else if (current.length >= 9) {
    return current;
  }

  return `${current}${key}`;
}

/**
 * Computes a percentage of a USDC balance using integer micro-USDC math (flooring down)
 * so "100%" / "Max" NEVER rounds up by 1 base unit above the actual on-chain balance
 * and never emits scientific notation.
 */
export function computePercentageAmount(
  balance: number,
  pct: number,
  exactUnits?: bigint,
): string {
  const units =
    typeof exactUnits === "bigint"
      ? exactUnits > 0n
        ? exactUnits
        : 0n
      : Number.isFinite(balance) && balance > 0
        ? BigInt(Math.floor(balance * 1_000_000))
        : 0n;

  if (units <= 0n) return "0";

  if (pct >= 1) {
    const whole = units / 1_000_000n;
    const frac = (units % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
    return frac ? `${whole.toString()}.${frac}` : whole.toString();
  }

  const bps = BigInt(Math.round(pct * 10_000));
  const partUnits = (units * bps) / 10_000n;
  // Format 25% / 50% / 75% to 2 decimal places (floored) for clean amounts
  const cents = partUnits / 10_000n;
  const whole = cents / 100n;
  const dec = (cents % 100n).toString().padStart(2, "0");
  return `${whole.toString()}.${dec}`;
}

const KEYS: readonly { label: string; value: string }[] = [
  { label: "1", value: "1" },
  { label: "2", value: "2" },
  { label: "3", value: "3" },
  { label: "4", value: "4" },
  { label: "5", value: "5" },
  { label: "6", value: "6" },
  { label: "7", value: "7" },
  { label: "8", value: "8" },
  { label: "9", value: "9" },
  { label: ".", value: "." },
  { label: "0", value: "0" },
  { label: "delete", value: "backspace" },
];

export interface NumericKeypadProps {
  value: string;
  onChange: (next: string) => void;
  /** Optional available balance for quick-fill percentage chips (25%, 50%, 75%, 100%). */
  balance?: number;
  /** Optional exact BigInt micro-USDC balance (avoids any float precision loss on 100%). */
  balanceUnits?: bigint;
  /** Base-unit decimals of the asset being entered (default 6 = USDC). */
  decimals?: number;
  /** Show the 25% / 50% / 75% / 100% percentage row (default true). */
  showPercentages?: boolean;
  /** Label for the 100% chip (default "100%"). */
  maxLabel?: string;
  /** Disable keypad interactions (e.g. while a transaction is executing). */
  disabled?: boolean;
  /** Listen for desktop physical keyboard digits/decimal/backspace (default true). */
  keyboardActive?: boolean;
  /** Compact button heights for bottom sheets so the full flow fits in one mobile screen. */
  compact?: boolean;
  className?: string;
}

export function NumericKeypad({
  value,
  onChange,
  balance = 0,
  balanceUnits,
  decimals = 6,
  showPercentages = true,
  maxLabel = "100%",
  disabled = false,
  keyboardActive = true,
  compact = false,
  className,
}: NumericKeypadProps) {
  const valueRef = useRef(value);
  const onChangeRef = useRef(onChange);
  const decimalsRef = useRef(decimals);
  useEffect(() => {
    valueRef.current = value;
    onChangeRef.current = onChange;
    decimalsRef.current = decimals;
  });

  useEffect(() => {
    if (!keyboardActive || disabled) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      ) {
        if (!(target instanceof HTMLInputElement && target.id === "fazer-amount-display")) {
          return;
        }
      }

      if (e.key >= "0" && e.key <= "9") {
        e.preventDefault();
        onChangeRef.current(applyKeypadKey(valueRef.current, e.key, decimalsRef.current));
      } else if (e.key === ".") {
        e.preventDefault();
        onChangeRef.current(applyKeypadKey(valueRef.current, ".", decimalsRef.current));
      } else if (e.key === "Backspace") {
        e.preventDefault();
        onChangeRef.current(applyKeypadKey(valueRef.current, "backspace", decimalsRef.current));
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [keyboardActive, disabled]);

  const hasBalance =
    (typeof balanceUnits === "bigint" && balanceUnits > 0n) ||
    (Number.isFinite(balance) && balance > 0);

  return (
    <div
      data-numeric-keypad=""
      className={cn("w-full max-w-[320px] mx-auto select-none", className)}
    >
      {showPercentages ? (
        <div className={cn("grid grid-cols-4 gap-2", compact ? "mb-2" : "mb-3")}>
          {[
            { label: "25%", pct: 0.25 },
            { label: "50%", pct: 0.5 },
            { label: "75%", pct: 0.75 },
            { label: maxLabel, pct: 1.0 },
          ].map((item) => (
            <button
              key={item.label}
              type="button"
              disabled={disabled || !hasBalance}
              onClick={() => {
                if (disabled || !hasBalance) return;
                onChange(
                  decimals === 6
                    ? computePercentageAmount(balance, item.pct, balanceUnits)
                    : presetAmountForDecimals(
                        balanceUnits ?? assetBalanceUnits(balance, decimals),
                        item.pct,
                        decimals,
                      ),
                );
              }}
              className={cn(
                "rounded-full border border-border/60 dark:border-white/[0.08] bg-muted/40 dark:bg-secondary hover:bg-muted dark:hover:bg-accent text-[12px] font-semibold text-foreground transition-all active:scale-95 select-none",
                compact ? "py-1" : "py-1.5",
                disabled || !hasBalance
                  ? "opacity-40 cursor-not-allowed"
                  : "cursor-pointer",
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : null}

      <div className={cn("grid grid-cols-3 gap-x-3", compact ? "gap-y-0.5" : "gap-y-1.5")}>
        {KEYS.map((k) => (
          <button
            key={k.label}
            type="button"
            disabled={disabled}
            onClick={() => {
              if (disabled) return;
              onChange(applyKeypadKey(value, k.value, decimals));
            }}
            className={cn(
              "w-full rounded-full flex items-center justify-center font-medium tabular-nums text-foreground hover:bg-muted/60 dark:hover:bg-accent active:scale-95 active:bg-muted dark:active:bg-accent transition-all select-none",
              compact
                ? "h-10 sm:h-11 text-[20px] sm:text-[22px]"
                : "h-11 sm:h-12 text-[22px] sm:text-[24px]",
              disabled ? "opacity-40 cursor-not-allowed" : "cursor-pointer",
            )}
            aria-label={k.label === "delete" ? "Backspace" : k.label}
          >
            {k.value === "backspace" ? (
              <div className="flex items-center justify-center">
                <Delete className="size-5 sm:size-6 text-foreground stroke-[1.5]" />
              </div>
            ) : (
              <span>{k.label}</span>
            )}
          </button>
        ))}
      </div>
    </div>
  );
}
