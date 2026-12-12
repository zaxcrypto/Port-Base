"use client";

import { FazerBootScreen } from "@/components/fazer-boot";
import { BlurredHomeSkeleton } from "@/components/mfa-lock-gate";
import { ReceiveDrawer } from "@/components/receive-drawer";
import { useTmaEntry } from "../use-tma-entry";

export function TmaReceiveView() {
  const { ready, waiting, close } = useTmaEntry();

  if (!ready) {
    return <FazerBootScreen label={waiting ? "Opening Receive" : "Open Fazer inside Telegram"} />;
  }

  return (
    <main className="min-h-dvh bg-background">
      <BlurredHomeSkeleton />
      <ReceiveDrawer isOpen onClose={close} />
    </main>
  );
}
