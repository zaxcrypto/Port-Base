"use client";

import { useEffect, useRef, useState } from "react";
import { ApprovalPrompt } from "@/components/approval-prompt";
import { DemoShell } from "../demo-shell";
import { DrawerPortal } from "@/components/drawer-shell";
import { SendSheet } from "@/app/(app)/send/send-wizard-parts";
import { useDemoApprover } from "../approver";
import { DEMO_ARC_BALANCE, DEMO_RECIPIENTS, demoArcFromTotal, demoTotal } from "../data";
import { DEMO_STATUS, DemoTouch, demoTapFlash, findControl, postDemoStatus, useSceneLoop, type DemoStatusMessage } from "../runtime";
import { DEMO_SEND_START, DemoSendWizard, type DemoSendState } from "../send-wizard";
import { DemoWalletHome } from "../wallet-home";
import { PLATFORM_NAMES } from "@/lib/platforms";

const sheet = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="Send USDC"]');
const status = (index: number, phase: "ready" | "confirming" | "sent", total: number) => {
  const who = DEMO_RECIPIENTS[index];
  return { index, phase, amount: who.amount, handle: who.handle, platform: who.platform, total };
};

const PIN_DIGITS = "482913";

/**
 * Wallet home -> Send -> Social Profile -> platform -> recipient -> amount -> review -> PIN -> receipt,
 * paying the next demo recipient on each loop. The phone frame runs the master timeline; a desktop
 * frame loaded with ?mirror=1 skips the script and replays the broadcast wizard state instead, so
 * both surfaces show the same payment in the same step at the same time.
 */
export function SendScene() {
  const [mirror] = useState(() => typeof window !== "undefined" && new URLSearchParams(window.location.search).has("mirror"));
  const [arc, setArc] = useState(DEMO_ARC_BALANCE);
  const [open, setOpen] = useState(false);
  const [send, setSend] = useState<DemoSendState>(DEMO_SEND_START);
  const [phase, setPhase] = useState<"ready" | "confirming" | "sent">("ready");
  const [pinState, setPinState] = useState<"idle" | "enter" | "verifying">("idle");
  const { approver, requestPin, close } = useDemoApprover();
  const patch = (next: Partial<DemoSendState>) => setSend((s) => ({ ...s, ...next }));
  const [turn, setTurn] = useState(0);
  const nextTurn = useRef(0);
  const openedRef = useRef(false);
  const pinTypedRef = useRef(false);
  const quickTapRef = useRef(false);
  const who = DEMO_RECIPIENTS[turn];

  const pinPhase = approver.phase === "password" ? "enter" : approver.phase === "verifying" ? "verifying" : "idle";

  // The master broadcasts its full wizard state after every commit, so the mirrored desktop
  // frame replays the payment step for step instead of running a second clock that could drift.
  useEffect(() => {
    if (mirror) return;
    postDemoStatus({
      ...status(turn, phase, demoTotal(arc)),
      scene: {
        open,
        step: send.step,
        typed: send.typed,
        lookup: send.lookup,
        typedAmount: send.amount,
        sending: send.sending,
        pin: pinPhase,
      },
    });
  }, [mirror, turn, phase, arc, open, send, pinPhase]);

  // The mirror applies every broadcast as its own local state, so the real wizard parts animate
  // their transitions exactly like they do on the phone.
  useEffect(() => {
    if (!mirror) return;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== window.parent) return;
      const data = event.data as Partial<DemoStatusMessage> | null;
      if (data?.type !== DEMO_STATUS) return;
      if (typeof data.total === "number") setArc(demoArcFromTotal(data.total));
      if (typeof data.index === "number") setTurn(data.index);
      if (data.phase === "ready" || data.phase === "confirming" || data.phase === "sent") setPhase(data.phase);
      const scene = data.scene;
      if (!scene) return;
      setOpen(scene.open);
      setSend({ step: scene.step, typed: scene.typed, lookup: scene.lookup, amount: scene.typedAmount, sending: scene.sending });
      setPinState(scene.pin);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [mirror]);

  // When the mirrored sheet first opens, re-enact the tap on the aside's quick action Send button,
  // so the desktop flow reads as launched from the quick action exactly like the real app.
  useEffect(() => {
    if (!mirror || !open || quickTapRef.current) return;
    quickTapRef.current = true;
    const aside = document.querySelector('[aria-labelledby="aside-quick-start"]');
    void demoTapFlash(findControl("Send", aside ?? document));
  }, [mirror, open]);

  // The mirror types the same PIN digits into its own real PinPad, so the dots fill in time with
  // the phone; the pad's own completion flips the sheet to Verifying.
  useEffect(() => {
    if (!mirror) return;
    if (pinState === "idle") {
      pinTypedRef.current = false;
      if (approver.phase !== "idle") close();
      return;
    }
    if (pinState !== "enter") return;
    if (approver.phase === "idle") requestPin();
    if (pinTypedRef.current) return;
    pinTypedRef.current = true;
    PIN_DIGITS.split("").forEach((digit, index) => {
      window.setTimeout(() => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: digit, bubbles: true }));
      }, 160 + index * 120);
    });
  }, [mirror, pinState, approver.phase, requestPin, close]);

  const { reduce } = useSceneLoop(async ({ wait, tap, type, find }) => {
    if (mirror) {
      await wait(60 * 60 * 1000);
      return;
    }
    // One continuous take, paced like a product video: the sheet opens on the first loop and stays
    // open, taps overlap the transitions they trigger, and steps auto-advance the moment they are
    // done. A full payment plays in about seven seconds, slow enough to read every step.
    const first = !openedRef.current;
    close();
    const index = nextTurn.current;
    nextTurn.current = (index + 1) % DEMO_RECIPIENTS.length;
    const recipient = DEMO_RECIPIENTS[index];
    const fresh: DemoSendState = { ...DEMO_SEND_START, step: "social-select" };
    setArc(DEMO_ARC_BALANCE);
    setTurn(index);
    setPhase("ready");

    /** The finger presses while the flow already moves on, so a tap never stalls the timeline. */
    const tapThrough = (target: Element | null | undefined) => {
      void tap(target, { fast: true }).catch(() => {});
    };

    if (first) {
      openedRef.current = true;
      setSend(fresh);
      setOpen(true);
      await find(sheet);
      await wait(650);
    } else {
      setSend(fresh);
    }

    // Platform -> handle, typed at a readable rhythm, recipient resolved with a beat to register.
    const platformButton = await find(() => sheet()?.querySelector<HTMLElement>(`img[alt="${PLATFORM_NAMES[recipient.platform]}"]`)?.closest("button"));
    tapThrough(platformButton);
    await wait(180);
    patch({ step: "social-handle" });
    await wait(140);
    const numeric = recipient.typed !== recipient.handle;
    const perTick = numeric ? 2 : 1;
    for (let at = 0; at < recipient.typed.length; at += perTick) {
      await wait(numeric ? 95 : 85);
      const chunk = recipient.typed.slice(at, at + perTick);
      setSend((s) => ({ ...s, typed: s.typed + chunk }));
    }
    patch({ lookup: "found" });
    await wait(550);

    // The keypad is already listening when the step mounts, so digits land immediately. They are
    // patched straight into the controlled state: keydown events can race the step's enter
    // transition and swallow the first digit, while the visible typing is identical either way.
    patch({ step: "amount" });
    await wait(220);
    for (const digit of recipient.amount) {
      await wait(115);
      setSend((s) => ({ ...s, amount: s.amount + digit }));
    }
    await wait(240);

    // A real beat on the review so the recipient and amount register, then the PIN digits land
    // while the sheet is still sliding up.
    patch({ step: "review" });
    await wait(900);
    tapThrough(findControl("Confirm", sheet() ?? document));
    await wait(180);
    setPhase("confirming");
    patch({ sending: true });
    const pinned = requestPin();
    await wait(140);
    await type(PIN_DIGITS, 120);
    await Promise.race([pinned, wait(2400)]);
    await wait(260);

    // The receipt lands underneath the closing PIN sheet and the balance drops in the same
    // instant the headline morphs to "Successfully sent".
    const nextArc = DEMO_ARC_BALANCE - Number(recipient.amount);
    close();
    setArc(nextArc);
    patch({ step: "status", sending: false });
    setPhase("sent");
    await wait(2800);
  });

  useEffect(() => {
    if (reduce) postDemoStatus(status(0, "sent", demoTotal(DEMO_ARC_BALANCE)));
  }, [reduce]);

  const resting: DemoSendState = { ...DEMO_SEND_START, step: "status", amount: DEMO_RECIPIENTS[0].amount };

  return (
    <DemoShell currentHref="/wallet">
      <DemoWalletHome arcBalance={arc} />
      <DrawerPortal isOpen={reduce || open} onClose={() => {}} zIndex="z-[100]">
        <SendSheet>
          <DemoSendWizard
            state={reduce ? resting : send}
            balance={arc}
            onAmount={(amount) => patch({ amount })}
            who={reduce ? DEMO_RECIPIENTS[0] : who}
          />
        </SendSheet>
      </DrawerPortal>
      <ApprovalPrompt approver={approver} />
      <DemoTouch />
    </DemoShell>
  );
}
