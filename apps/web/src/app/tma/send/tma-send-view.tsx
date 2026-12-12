"use client";

import { motion } from "motion/react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef } from "react";
import { DrawerPortal } from "@/components/drawer-shell";
import { FazerBootScreen } from "@/components/fazer-boot";
import { BlurredHomeSkeleton } from "@/components/mfa-lock-gate";
import { SendForm } from "@/app/(app)/send/send-form";
import { TmaSendPrefillConsumptionContext } from "@/app/(app)/send/send-wizard";
import { useTelegramWebApp } from "@/lib/telegram-context";
import { markTmaSendStartParamConsumed, tmaSendStartParamMatchesQuery } from "@/lib/telegram-web-app";
import { useTmaEntry } from "../use-tma-entry";

const TMA_SEND_CONSUMED_QUERY_PARAMS = ["to", "amount", "platform", "chain", "address", "source"] as const;

export function TmaSendView({ passkeyAbove }: { passkeyAbove: string }) {
  const { ready, waiting, close } = useTmaEntry();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { startParam } = useTelegramWebApp();
  const queryString = searchParams.toString();
  const consumedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(queryString);
    if (!TMA_SEND_CONSUMED_QUERY_PARAMS.some((key) => params.has(key))) {
      consumedKeyRef.current = null;
    }
  }, [queryString]);

  // The watcher inside SendWizard calls this only after its recipient/address prefill effect has
  // been accepted. Effects never run before hydration, and AppLockGate does not mount this subtree
  // while locked, so the URL and start_param are cleared strictly after the wizard consumed them.
  const handlePrefillConsumed = useCallback(
    (queryKey: string) => {
      if (consumedKeyRef.current === queryKey || pathname !== "/tma/send") return;
      consumedKeyRef.current = queryKey;
      const params = new URLSearchParams(queryString);
      if (startParam && tmaSendStartParamMatchesQuery(startParam, params)) {
        markTmaSendStartParamConsumed(startParam);
      }
      let touched = false;
      for (const key of TMA_SEND_CONSUMED_QUERY_PARAMS) {
        if (params.has(key)) {
          params.delete(key);
          touched = true;
        }
      }
      if (!touched) return;
      const rest = params.toString();
      router.replace(rest ? `${pathname}?${rest}` : pathname, { scroll: false });
    },
    [pathname, queryString, startParam, router],
  );

  if (!ready) {
    return <FazerBootScreen label={waiting ? "Opening Send" : "Open Fazer inside Telegram"} />;
  }

  return (
    <main className="min-h-dvh bg-background">
      <BlurredHomeSkeleton />
      <DrawerPortal isOpen onClose={close} zIndex="z-[90]">
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label="Send USDC"
          layout
          initial={{ y: "100%" }}
          animate={{ y: 0 }}
          exit={{ y: "100%" }}
          transition={{
            y: { duration: 0.22, ease: [0.16, 1, 0.3, 1] },
            layout: { duration: 0.3, ease: [0.16, 1, 0.3, 1] },
          }}
          onClick={(event) => event.stopPropagation()}
          className="relative z-10 flex h-[86dvh] max-h-[92dvh] w-full max-w-lg transform-gpu flex-col overflow-hidden rounded-t-[28px] border-t border-border bg-card shadow-2xl"
        >
          <div className="mx-auto mt-3 h-1.5 w-11 shrink-0 rounded-full bg-muted-foreground/25" />
          <div className="flex min-h-0 flex-1 flex-col">
            <TmaSendPrefillConsumptionContext.Provider value={handlePrefillConsumed}>
              <SendForm passkeyAbove={passkeyAbove} inDrawer onDone={close} className="min-h-0 flex-1 border-0 shadow-none" />
            </TmaSendPrefillConsumptionContext.Provider>
          </div>
        </motion.div>
      </DrawerPortal>
    </main>
  );
}
