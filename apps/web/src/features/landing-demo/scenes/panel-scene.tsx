"use client";

import { useState } from "react";
import { ApprovalPrompt } from "@/components/approval-prompt";
import { useDemoApprover } from "../approver";
import { DEMO_ARC_BALANCE, DEMO_SEND_AMOUNT } from "../data";
import { DemoTouch, findControl, useSceneLoop } from "../runtime";
import { DEMO_SEND_START, DemoSendWizard, type DemoSendState } from "../send-wizard";

const START: DemoSendState = { ...DEMO_SEND_START, step: "amount", typed: "", lookup: "found" };

/** The extension's Side Panel: Pay from a profile opens straight on the amount. */
export function PanelScene() {
  const [send, setSend] = useState<DemoSendState>(START);
  const { approver, requestPin, close } = useDemoApprover();
  const patch = (next: Partial<DemoSendState>) => setSend((s) => ({ ...s, ...next }));

  const { reduce } = useSceneLoop(async ({ wait, tap, type, find }) => {
    close();
    setSend(START);
    await wait(1400);
    await type(DEMO_SEND_AMOUNT, 280);
    await wait(900);
    await tap(findControl("Review"));
    patch({ step: "review" });
    await wait(1600);
    await tap(findControl("Confirm"));
    patch({ sending: true });
    const pinned = requestPin();
    await find(() => document.querySelector('[role="dialog"][aria-label="Enter Your Fazer PIN"]'));
    await wait(600);
    await type("482913", 190);
    await pinned;
    await wait(900);
    close();
    await wait(260);
    patch({ step: "status", sending: false });
    await wait(5600);
  });

  return (
    <div className="flex h-dvh flex-col bg-card">
      <DemoSendWizard
        state={reduce ? { ...START, step: "status", amount: DEMO_SEND_AMOUNT } : send}
        balance={DEMO_ARC_BALANCE}
        onAmount={(amount) => patch({ amount })}
        inDrawer={false}
        focused
      />
      <ApprovalPrompt approver={approver} />
      <DemoTouch />
    </div>
  );
}
