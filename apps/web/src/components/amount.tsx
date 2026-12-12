"use client";

import NumberFlow from "@number-flow/react";
import { cn } from "@/lib/utils";

/**
 * A USDC amount whose digits roll to each new value (NumberFlow respects reduced motion).
 * Display only: pass a number converted from base units with formatUsdc, never do math on it.
 */
export function Amount({
  value,
  prefix,
  maximumFractionDigits = 6,
  className,
  showUnit = true,
}: {
  value: number;
  prefix?: string;
  maximumFractionDigits?: number;
  className?: string;
  showUnit?: boolean;
}) {
  return (
    <span className={cn("inline-flex items-baseline gap-2 leading-none", className)}>
      <NumberFlow
        value={value}
        prefix={prefix}
        format={{ minimumFractionDigits: 2, maximumFractionDigits }}
        className="font-semibold tracking-[-0.05em] fazer-num"
      />
      {showUnit ? (
        <span className="text-[max(0.3em,13px)] font-semibold text-muted-foreground">USDC</span>
      ) : null}
    </span>
  );
}
