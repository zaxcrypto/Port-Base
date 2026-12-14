"use client";

import { useEffect, useRef, useState } from "react";
import { FazerBootScreen } from "@/components/fazer-boot";
import { useNetworkMode } from "@/lib/network-mode-client";
import { shouldDismissModeOverlay } from "@/lib/mode-overlay-rule";
import { getWalletResolutionSnapshot, subscribeWalletResolution } from "@/lib/use-live-wallet";

const FADE_OUT_MS = 200;
const EVAL_TICK_MS = 120;

/**
 * Branded network-switch splash: the canonical Fazer boot mark shown purely from client-side
 * transition state while a Mainnet <-> Testnet flip rehydrates. It opens on any observed mode
 * value flip (the toggle, a cross-tab convergence, a worker push - all of them rehydrate the
 * wallet), never on browser-tab or in-app navigation because those never change the mode value.
 * It dismisses the instant the switched mode's wallet read settles on screen, bounded by the
 * minimum frame and the hard cap in the shared rule, and it triggers zero API/RPC work of its
 * own: the resolution signal is a passive observation of reads the wallet surfaces already
 * perform.
 */
export function NetworkModeOverlay() {
  const [mode] = useNetworkMode();
  const [phase, setPhase] = useState<"closed" | "open" | "closing">("closed");
  // Opening only on a value CHANGE keeps cold boots on the regular boot screen instead of
  // double-splashing; a flip-back retimes the window because the newest mode must hydrate.
  const prevModeRef = useRef(mode);
  const openAtRef = useRef(0);
  const targetModeRef = useRef(mode);

  useEffect(() => {
    if (mode === prevModeRef.current) return;
    prevModeRef.current = mode;
    targetModeRef.current = mode;
    openAtRef.current = Date.now();
    setPhase("open");
  }, [mode]);

  useEffect(() => {
    if (phase !== "open") return;

    let closeTimer: ReturnType<typeof setTimeout> | null = null;
    const finish = () => {
      setPhase("closing");
      closeTimer = setTimeout(() => setPhase("closed"), FADE_OUT_MS);
    };

    const evaluate = () => {
      if (
        shouldDismissModeOverlay({
          openAt: openAtRef.current,
          now: Date.now(),
          targetMode: targetModeRef.current,
          resolution: getWalletResolutionSnapshot(),
        })
      ) {
        finish();
      }
    };

    evaluate();
    const unsubscribe = subscribeWalletResolution(evaluate);
    const tick = setInterval(evaluate, EVAL_TICK_MS);
    return () => {
      unsubscribe();
      clearInterval(tick);
      if (closeTimer) clearTimeout(closeTimer);
    };
  }, [phase]);

  if (phase === "closed") return null;
  return (
    <div
      data-testid="network-mode-overlay"
      className={`fixed inset-0 z-[220] transition-opacity duration-200 ease-out motion-reduce:transition-none ${
        phase === "closing" ? "opacity-0" : "opacity-100"
      }`}
    >
      <FazerBootScreen embedded />
    </div>
  );
}
