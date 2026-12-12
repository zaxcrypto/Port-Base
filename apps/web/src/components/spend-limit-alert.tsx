"use client";

import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState } from "react";
import { FloatingAsidePortal } from "@/components/floating-aside-portal";
import { useQuickSettings } from "@/components/quick-settings-drawer";
import { Button } from "@/components/ui/button";

const AUTO_DISMISS_MS = 8000;

const ACTION_VERB = {
  send: "Sending",
  bridge: "Bridging",
  deposit: "Depositing",
  mint: "Minting",
} as const;

export function SpendLimitAlert({
  open = true,
  dailyLimit,
  remaining,
  amount,
  action = "send",
  onCancel,
}: {
  open?: boolean;
  dailyLimit: string;
  remaining: string;
  amount: string;
  action?: keyof typeof ACTION_VERB;
  onCancel?: () => void;
}) {
  const [dismissedForAmount, setDismissedForAmount] = useState<string | null>(null);
  const { openQuickSettings } = useQuickSettings();

  const visible = open && dismissedForAmount !== amount;

  useEffect(() => {
    if (!visible) return;
    document.body.classList.add("settings-dirty");
    const timer = setTimeout(() => {
      setDismissedForAmount(amount);
    }, AUTO_DISMISS_MS);

    return () => {
      clearTimeout(timer);
      document.body.classList.remove("settings-dirty");
    };
  }, [visible, amount]);

  function handleIncreaseLimit() {
    setDismissedForAmount(amount);
    openQuickSettings("spending");
  }

  function handleCancel() {
    setDismissedForAmount(amount);
    onCancel?.();
  }

  return (
    <FloatingAsidePortal zIndex="z-[105]" isOpen={visible} placement="main-center">
      <AnimatePresence>
        {visible ? (
          <motion.div
            role="alert"
            initial={{ y: 72, opacity: 0, scale: 0.96 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            exit={{ y: 72, opacity: 0, scale: 0.96 }}
            transition={{ type: "spring", stiffness: 360, damping: 30 }}
            className="w-full max-w-[390px] mx-auto"
          >
            <div className="surface space-y-2.5 rounded-[24px] p-4 sm:px-5 sm:py-4 border border-border/80 bg-card/95 backdrop-blur-xl text-left">
              <div className="space-y-0.5">
                <p className="text-[13.5px] font-semibold tracking-[-0.01em] text-foreground">
                  Daily spending limit exceeded
                </p>
                <p className="text-[12px] text-destructive leading-snug text-pretty">
                  {ACTION_VERB[action]} {amount} USDC exceeds your {dailyLimit} USDC limit ({remaining} USDC left).
                </p>
              </div>
              <div className="flex flex-col gap-1">
                <Button
                  type="button"
                  size="default"
                  className="w-full rounded-full h-9.5 text-[13.5px] font-semibold tracking-[-0.01em] bg-theme-btn text-white hover:opacity-95 shadow-none active:scale-[0.98] transition-all cursor-pointer"
                  onClick={handleIncreaseLimit}
                >
                  Increase limit
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="w-full rounded-full h-8 text-[12.5px] font-medium text-muted-foreground hover:text-foreground cursor-pointer"
                  onClick={handleCancel}
                >
                  Cancel
                </Button>
              </div>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </FloatingAsidePortal>
  );
}
