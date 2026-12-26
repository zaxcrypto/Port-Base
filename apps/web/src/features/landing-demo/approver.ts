"use client";

import { useCallback, useRef, useState } from "react";
import type { Approver, PasswordAsk } from "@/lib/use-approval";

const PIN_ASK: PasswordAsk = { label: "Payment PIN", message: null, canUsePasskey: true, isPin: true };

/**
 * A local stand-in for `useApproval` so the real `ApprovalPrompt` renders its PIN sheet in the
 * demo. Nothing is verified: the scene types six digits and the sheet closes after "Verifying".
 */
export function useDemoApprover() {
  const [phase, setPhase] = useState<Approver["phase"]>("idle");
  const [ask, setAsk] = useState<PasswordAsk | null>(null);
  const submitted = useRef<(() => void) | null>(null);

  const approver: Approver = {
    phase,
    ask,
    activeAction: null,
    canUsePassword: true,
    isPin: true,
    run: (() => Promise.reject(new Error("The demo approves nothing."))) as unknown as Approver["run"],
    usePasswordInstead: () => {},
    submit: () => {
      setPhase("verifying");
      submitted.current?.();
      submitted.current = null;
    },
    cancel: () => {},
    switchToPasskey: async () => {},
  };

  /** Opens the PIN sheet; resolves once the PinPad completes. */
  const requestPin = useCallback(
    () =>
      new Promise<void>((resolve) => {
        submitted.current = resolve;
        setPhase("password");
        setAsk(PIN_ASK);
      }),
    [],
  );

  const close = useCallback(() => {
    submitted.current = null;
    setAsk(null);
    setPhase("idle");
  }, []);

  return { approver, requestPin, close };
}
