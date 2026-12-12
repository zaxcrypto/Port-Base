"use client";

import { useId } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { PLATFORM_INFO, type Platform } from "@/lib/platforms";
import { DEFAULT_REFUND_DAYS, MAX_REFUND_DAYS, MIN_REFUND_DAYS } from "@/lib/refund-days";
import { cn } from "@/lib/utils";

const DAYS = Array.from({ length: MAX_REFUND_DAYS - MIN_REFUND_DAYS + 1 }, (_, i) => MIN_REFUND_DAYS + i);

export const daysLabel = (days: number) => (days === 1 ? "1 day" : `${days} days`);

/**
 * For someone not on Fazer yet, whose payment waits in escrow: how long it waits before it can come back to
 * the sender, and, for an X account, whether a reply on X can claim it. Both apply to this one payment.
 */
export function PaymentOptions({
  platform = "x",
  refundDays,
  replyClaim,
  onChange,
  className,
}: {
  platform?: Platform;
  refundDays: number;
  replyClaim: boolean;
  onChange: (next: { refundDays?: number; replyClaim?: boolean }) => void;
  className?: string;
}) {
  const id = useId();
  return (
    <div className={cn("fazer-divide rounded-2xl bg-muted/70 text-[14px]", className)}>
      <div className="flex items-center justify-between gap-3 px-4 py-2.5">
        <span id={`${id}-days-label`} className="text-muted-foreground">
          If unclaimed, back to you in
        </span>
        <Select value={String(refundDays)} onValueChange={(value) => onChange({ refundDays: Number(value) })}>
          <SelectTrigger aria-labelledby={`${id}-days-label`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {DAYS.map((days) => (
              <SelectItem key={days} value={String(days)} hint={days === DEFAULT_REFUND_DAYS ? "Default" : undefined}>
                {daysLabel(days)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {!PLATFORM_INFO[platform].replyClaims ? null : (
        <div className="flex items-center justify-between gap-3 px-4 py-2.5">
          <div className="min-w-0">
            <label htmlFor={`${id}-reply`} className="font-medium">
              Claim by X reply
            </label>
          </div>
          <Switch
            id={`${id}-reply`}
            checked={replyClaim}
            onCheckedChange={(checked) => onChange({ replyClaim: checked })}
            aria-describedby={`${id}-reply-note`}
          />
        </div>
      )}
    </div>
  );
}
