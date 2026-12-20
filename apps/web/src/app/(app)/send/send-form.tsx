"use client";

import { useEffect, useRef } from "react";
import type { Platform } from "@/lib/platforms";
import type { ParsedPaymentQr } from "@/lib/qr-parser";
import { useOnAnotherSite } from "@/lib/on-another-site";
import { useSend } from "./use-send";
import { SendWizard, type EvmChainId } from "./send-wizard";
import { cn } from "@/lib/utils";

/** The send page & drawer: interactive step-by-step wizard */
export function SendForm({
  passkeyAbove,
  className,
  inDrawer,
  onDone,
  onStateChange,
  initialQrScan,
  initialRecipient,
  initialAsset,
  initialChain,
  focusedPay = false,
  reportReady = false,
}: {
  passkeyAbove: string;
  className?: string;
  inDrawer?: boolean;
  onDone?: () => void;
  onStateChange?: (state: { platform: Platform; handle: string; amount: string }) => void;
  initialQrScan?: ParsedPaymentQr | null;
  initialRecipient?: { platform: Platform; handle: string } | null;
  initialAsset?: string | null;
  initialChain?: EvmChainId | "solana" | null;
  focusedPay?: boolean;
  reportReady?: boolean;
}) {
  const onAnotherSite = useOnAnotherSite();
  const flow = useSend(passkeyAbove, { onAnotherSite, lookupRecipient: !focusedPay });

  const onStateChangeRef = useRef(onStateChange);
  useEffect(() => {
    onStateChangeRef.current = onStateChange;
  }, [onStateChange]);

  useEffect(() => {
    onStateChangeRef.current?.({
      platform: flow.platform,
      handle: flow.handle,
      amount: flow.amount,
    });
  }, [flow.platform, flow.handle, flow.amount]);

  return (
    <div
      className={cn(
        "w-full overflow-hidden transition-all flex flex-col",
        inDrawer && "flex-1 min-h-0",
        !inDrawer && "w-full md:max-w-lg mx-auto surface rounded-[28px] sm:rounded-[32px] border border-border/80 shadow-xs md:min-h-[calc(100dvh-130px)] md:max-h-[820px]",
        className
      )}
    >
      <SendWizard
        flow={flow}
        inDrawer={inDrawer}
        onDone={onDone}
        initialQrScan={initialQrScan}
        initialRecipient={initialRecipient}
        initialAsset={initialAsset}
        initialChain={initialChain}
        focusedPay={focusedPay}
        reportReady={reportReady}
      />
    </div>
  );
}

