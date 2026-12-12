"use client";

import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import {
  ClaimAuthStep,
  ClaimedReceipt,
  ClaimNextButton,
  ClaimStepper,
  ClaimStepsCard,
  PaymentSummaryHero,
  SignInWithOAuth,
  Terms,
} from "@/app/claim/claim-flow";
import { DemoShell } from "../demo-shell";
import { toast } from "@/components/dynamic-island-toast";
import { PageHeader } from "@/components/page-header";
import {
  DEMO_ARC_BALANCE,
  DEMO_CLAIM_AMOUNT,
  DEMO_CLAIM_HANDLE,
  DEMO_PAYMENT_ID,
  DEMO_SENDER,
  DEMO_TX_HASH,
  DEMO_WALLET_ADDRESS,
} from "../data";
import { DemoTouch, findControl, useSceneLoop } from "../runtime";
import { DemoWalletHome } from "../wallet-home";

type Phase = "sign-in" | "verified" | "claiming" | "claimed" | "home";

const SHORT_DEST = `${DEMO_WALLET_ADDRESS.slice(0, 6)}…${DEMO_WALLET_ADDRESS.slice(-4)}`;
const STEP_MOTION = {
  initial: { opacity: 0, x: 14 },
  animate: { opacity: 1, x: 0 },
  exit: { opacity: 0, x: -14 },
  transition: { duration: 0.18 },
};

/** A payment link: verify the X account, claim, and watch it land in the wallet. */
export function ClaimScene() {
  const [phase, setPhase] = useState<Phase>("sign-in");
  const [arc, setArc] = useState(DEMO_ARC_BALANCE);

  const { reduce } = useSceneLoop(async ({ wait, tap }) => {
    setPhase("sign-in");
    setArc(DEMO_ARC_BALANCE);
    await wait(500);
    await tap(findControl(`Continue as @${DEMO_CLAIM_HANDLE}`, document.querySelector("main") ?? document), { fast: true });
    await wait(200);
    setPhase("verified");
    await wait(450);
    await tap(findControl("Next", document.querySelector("main") ?? document), { fast: true });
    setPhase("claiming");
    await wait(750);
    setPhase("claimed");
    await wait(2000);
    await tap(findControl("Done", document.querySelector("main") ?? document), { fast: true });
    setPhase("home");
    await wait(250);
    setArc(DEMO_ARC_BALANCE + Number(DEMO_CLAIM_AMOUNT));
    toast.success(`+${DEMO_CLAIM_AMOUNT} USDC received on Arc!`);
    await wait(2200);
  });

  const shown: Phase = reduce ? "claimed" : phase;

  if (shown === "home") {
    return (
      <DemoShell currentHref="/wallet">
        <DemoWalletHome arcBalance={arc} />
        <DemoTouch />
      </DemoShell>
    );
  }

  return (
    <DemoShell currentHref="/claim">
      <PageHeader title="Claim" />
      <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar flex flex-col w-full xl:max-w-lg mx-auto px-4 sm:px-6 md:px-8 xl:px-0 pb-0 xl:pb-6">
        <div className="space-y-4 pb-28 xl:pb-0">
          <AnimatePresence mode="wait" initial={false}>
            {shown === "claiming" || shown === "claimed" ? (
              <motion.section key="claimed" {...STEP_MOTION} className="space-y-4">
                <ClaimedReceipt
                  settled={shown === "claimed"}
                  amount={DEMO_CLAIM_AMOUNT}
                  shortDest={SHORT_DEST}
                  displayDest={DEMO_WALLET_ADDRESS}
                  chainLabel="Arc Network"
                  chainIcon="/brand/arc.svg"
                  txHash={shown === "claimed" ? DEMO_TX_HASH : null}
                  explorerUrl={null}
                  paymentId={DEMO_PAYMENT_ID}
                  onDone={() => {}}
                />
              </motion.section>
            ) : (
              <motion.section key="claim-two-steps" {...STEP_MOTION} aria-label="Complete your claim" className="space-y-4">
                <PaymentSummaryHero senderHandle={DEMO_SENDER.handle} avatarUrl={DEMO_SENDER.avatar} amount={DEMO_CLAIM_AMOUNT} />
                <ClaimStepsCard
                  stepper={<ClaimStepper isAuthenticated={shown === "verified"} isAuthStepConfirmed={false} requiresPassword={false} isPasswordVerified={false} />}
                >
                  {shown === "sign-in" ? (
                    <ClaimAuthStep platform="x" title="Sign in to verify ownership">
                      <div className="flex flex-col items-center space-y-3">
                        <SignInWithOAuth
                          platform="x"
                          returnPath="/claim"
                          handle={DEMO_CLAIM_HANDLE}
                          label={`Continue as @${DEMO_CLAIM_HANDLE}`}
                          terms={false}
                          compact
                          chevron
                        />
                        <Terms />
                      </div>
                    </ClaimAuthStep>
                  ) : (
                    <ClaimAuthStep platform="x" title={<>Verified as @{DEMO_CLAIM_HANDLE}</>} subtitle={<>Ownership verified on X</>}>
                      <div className="flex flex-col items-center">
                        <ClaimNextButton />
                      </div>
                    </ClaimAuthStep>
                  )}
                </ClaimStepsCard>
              </motion.section>
            )}
          </AnimatePresence>
        </div>
      </div>
      <DemoTouch />
    </DemoShell>
  );
}
