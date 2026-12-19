"use client";

import { History } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useLayoutEffect, useState } from "react";
import { BridgeHistoryDrawer } from "@/components/bridge-history-drawer";
import { CctpBridgeView } from "@/components/cctp-bridge-view";
import { PageHeader } from "@/components/page-header";
import { useLazyMount } from "@/lib/use-lazy-mount";

export function BridgePageClient() {
  const router = useRouter();
  const historyRequested = useSearchParams().get("tab") === "history";
  const [historyOpened, setHistoryOpened] = useState(false);
  const historyOpen = historyRequested || historyOpened;
  const renderHistory = useLazyMount(historyOpen);

  useLayoutEffect(() => () => setHistoryOpened(false), []);

  const closeHistory = () => {
    setHistoryOpened(false);
    if (historyRequested) router.replace("/bridge", { scroll: false });
  };

  const historyButton = <BridgeHistoryButton onClick={() => setHistoryOpened(true)} />;

  return (
    <>
      <PageHeader title="CCTP Bridge" rightAction={historyButton} />
      <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar flex flex-col w-full xl:max-w-lg mx-auto px-4 sm:px-6 md:px-8 xl:px-0 pb-0 xl:pb-6">
        <div className="pb-28 xl:pb-0">
          <CctpBridgeView />
        </div>
      </div>
      {renderHistory ? (
        <BridgeHistoryDrawer isOpen={historyOpen} onClose={closeHistory} />
      ) : null}
    </>
  );
}

export function BridgeHistoryButton({ onClick }: { onClick?: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="Bridge History"
      title="Bridge History"
      className="size-9 sm:size-10 rounded-full bg-white/12 hover:bg-white/22 xl:bg-white xl:hover:bg-neutral-50 xl:text-neutral-900 xl:border xl:border-black/10 xl:dark:bg-[#12151c] xl:dark:text-white xl:dark:border-white/15 xl:dark:hover:bg-[#1a1e27] active:scale-95 text-white flex items-center justify-center transition-all cursor-pointer backdrop-blur-xs shadow-xs shrink-0"
    >
      <History className="size-4.5" />
    </button>
  );
}
