"use client";

import { useEffect, useState } from "react";
import { DemoShell } from "../demo-shell";
import { toast } from "@/components/dynamic-island-toast";
import { PageHeader } from "@/components/page-header";
import { DEMO_ARC_BALANCE, DEMO_INCOMING, demoArcFromTotal } from "../data";
import { DEMO_STATUS, useSceneLoop, type DemoStatusMessage } from "../runtime";
import { DemoWalletHome } from "../wallet-home";

const amountFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

/**
 * The full desktop wallet. Standalone it plays its own incoming-payments loop; framed with
 * ?mirror=1 it instead follows the hero phones send loop exactly - same balance, same tick - so
 * the desktop surface, the phone and the headline can never drift apart.
 */
export function WalletScene() {
  const [arc, setArc] = useState(DEMO_ARC_BALANCE);
  const [mirror] = useState(() => typeof window !== "undefined" && new URLSearchParams(window.location.search).has("mirror"));

  useEffect(() => {
    if (!mirror) return;
    let lastSent = -1;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== window.parent) return;
      const data = event.data as Partial<DemoStatusMessage> | null;
      if (data?.type !== DEMO_STATUS || typeof data.total !== "number") return;
      setArc(demoArcFromTotal(data.total));
      if (data.phase === "sent" && typeof data.index === "number" && data.index !== lastSent) {
        lastSent = data.index;
        toast.success(`Sent ${amountFormat.format(Number(data.amount))} USDC to @${data.handle}`, "Balance updated everywhere");
      }
      if (data.phase === "ready") lastSent = -1;
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [mirror]);

  useSceneLoop(async ({ wait }) => {
    if (mirror) {
      await wait(60 * 60 * 1000);
      return;
    }
    let balance = DEMO_ARC_BALANCE;
    setArc(balance);
    for (const payment of DEMO_INCOMING) {
      await wait(4200);
      balance += payment.amount;
      setArc(balance);
      toast.success(`+${payment.amount.toFixed(2)} USDC received on Arc!`, `From ${payment.handle}`);
    }
    await wait(4200);
  });


  return (
    <DemoShell currentHref="/wallet">
      <PageHeader title="Home" hideOnMobile />
      <DemoWalletHome arcBalance={arc} />
    </DemoShell>
  );
}
