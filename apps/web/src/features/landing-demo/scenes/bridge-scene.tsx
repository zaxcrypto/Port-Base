"use client";

import { useState } from "react";
import { BridgeHistoryButton } from "@/app/(app)/bridge/bridge-page-client";
import { DemoShell } from "../demo-shell";
import { CctpBridgeView } from "@/components/cctp-bridge-view";
import { PageHeader } from "@/components/page-header";
import { BridgeStateProvider, type BridgeContextType, type BridgeTxState } from "@/lib/bridge-context";
import { DEMO_ARC_BALANCE, DEMO_CHAIN_BALANCES, DEMO_TX_HASH } from "../data";
import { DemoTouch, findControl, useSceneLoop } from "../runtime";

const AMOUNT = "250";
const BALANCES = { arc: { usdc: DEMO_ARC_BALANCE, gas: DEMO_ARC_BALANCE }, ...DEMO_CHAIN_BALANCES };

function transfer(step: BridgeTxState["currentStep"], done = false): BridgeTxState {
  return {
    isActive: !done,
    isCompleted: done,
    isFailed: false,
    currentStep: done ? 4 : step,
    sourceChainId: "arc",
    destChainId: "base",
    sourceChain: "Arc",
    destChain: "Base",
    amount: AMOUNT,
    receiveAmount: AMOUNT,
    isManualClaim: false,
    startTime: 0,
    ...(step > 1 || done ? { approvalTxHash: DEMO_TX_HASH } : {}),
    ...(step > 2 || done ? { burnTxHash: DEMO_TX_HASH } : {}),
    ...(done ? { mintTxHash: DEMO_TX_HASH } : {}),
  };
}

const chainButton = (shortName: string) =>
  Array.from(document.querySelectorAll<HTMLButtonElement>("main button")).find(
    (b) => b.closest(".absolute") && b.querySelector(`img[alt*="${shortName}"]`) && !b.disabled,
  );

/** The real CCTP bridge view playing a native USDC transfer from Arc to Base. */
export function BridgeScene() {
  const [txState, setTxState] = useState<BridgeTxState | null>(null);
  const [run, setRun] = useState(0);

  const { reduce } = useSceneLoop(async ({ wait, tap, type, find }) => {
    setTxState(null);
    setRun((n) => n + 1);
    await wait(500);

    const selectors = () => Array.from(document.querySelectorAll<HTMLButtonElement>("main button")).filter((b) => /Select chain|Arc|Base/.test(b.textContent ?? "") && b.className.includes("h-11 px-3"));
    await tap(await find(() => selectors()[0]), { click: true, fast: true });
    await wait(140);
    await tap(await find(() => chainButton("Arc")), { click: true, fast: true });
    await wait(140);
    await tap(await find(() => selectors()[1]), { click: true, fast: true });
    await wait(140);
    await tap(await find(() => chainButton("Base")), { click: true, fast: true });
    await wait(200);
    await type(AMOUNT, 120);
    await wait(200);

    await tap(findControl("Preview", document.querySelector("main") ?? document), { fast: true });
    setTxState(transfer(1));
    await wait(520);
    setTxState(transfer(2));
    await wait(580);
    setTxState(transfer(3));
    await wait(680);
    setTxState(transfer(4));
    await wait(420);
    setTxState(transfer(4, true));
    await wait(2400);
  });

  const value: BridgeContextType = {
    txState: reduce ? transfer(4, true) : txState,
    startBridge: async () => {},
    executeManualClaim: async () => {},
    isClaimingManual: false,
    retryBridge: () => {},
    resetBridge: () => setTxState(null),
    isBridgeDrawerOpen: false,
    setIsBridgeDrawerOpen: () => {},
  };

  return (
    <DemoShell currentHref="/bridge">
      <PageHeader title="CCTP Bridge" rightAction={<BridgeHistoryButton />} />
      <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar flex flex-col w-full xl:max-w-lg mx-auto px-4 sm:px-6 md:px-8 xl:px-0 pb-0 xl:pb-6">
        <div className="pb-28 xl:pb-0">
          <BridgeStateProvider value={value}>
            <CctpBridgeView key={run} active={false} balances={BALANCES} />
          </BridgeStateProvider>
        </div>
      </div>
      <DemoTouch />
    </DemoShell>
  );
}
