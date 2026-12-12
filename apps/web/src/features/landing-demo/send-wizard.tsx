"use client";

import { ChevronRight, RotateCw } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import Image from "next/image";
import {
  CRYPTO_WALLET_TILE_LOGOS,
  FazerUserModeLogo,
  RecipientAtPrefix,
  RecipientHandleField,
  SOCIAL_PLATFORMS,
  SOCIAL_TILE_LOGOS,
  SendAmountDisplay,
  SendBackButton,
  SendCloseButton,
  SendFooterBar,
  SendHeaderBar,
  SendHeaderSpacer,
  SendModeGrid,
  SendModeLogos,
  SendModeOption,
  SendRecipientPill,
  SendReviewAmount,
  SendReviewCard,
  SendReviewFeeRow,
  SendReviewFree,
  SendReviewRow,
  SendReviewTotalRow,
  SendStepTitle,
  SendTokenPill,
  SendWizardButton,
  SendWizardFrame,
  SocialPlatformOption,
  SocialRecipientCard,
  SocialRecipientFound,
  SocialRecipientSkeleton,
  sendBodyClass,
} from "@/app/(app)/send/send-wizard-parts";
import { FazerReceiptActions, FazerReceiptBrand, FazerReceiptCard } from "@/components/fazer-receipt";
import { NumericKeypad } from "@/components/numeric-keypad";
import { typedById } from "@/lib/platforms";
import { DEMO_PAYMENT_ID, DEMO_RECIPIENT, DEMO_TX_HASH, type DemoRecipient } from "./data";

export type DemoSendStep = "mode" | "social-select" | "social-handle" | "amount" | "review" | "status";

export type DemoSendState = {
  step: DemoSendStep;
  typed: string;
  lookup: "idle" | "loading" | "found";
  amount: string;
  sending: boolean;
};

export const DEMO_SEND_START: DemoSendState = { step: "mode", typed: "", lookup: "idle", amount: "", sending: false };

const STEP_TITLE: Partial<Record<DemoSendStep, string>> = {
  "social-select": "Select Social Platform",
  review: "Review Payment",
};


/** Thousand separators for display only; `state.amount` stays the exact decimal string the keypad edits. */
function commaAmount(amount: string): string {
  const [whole, fraction] = amount.split(".");
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (fraction ? "." + fraction : "");
}

const STEP_MOTION = {
  initial: { opacity: 0, x: 8 },
  animate: { opacity: 1, x: 0 },
  exit: { opacity: 0, x: -8, transition: { duration: 0.07, ease: [0.2, 0, 0, 1] as const } },
  transition: { duration: 0.11, ease: [0.2, 0, 0, 1] as const },
};

/**
 * The send wizard's screens, step by step, from the same parts the live wizard renders. The scene
 * drives `state`; the keypad's own keydown handling feeds `onAmount`.
 */
export function DemoSendWizard({
  state,
  balance,
  onAmount,
  inDrawer = true,
  focused = false,
  who = DEMO_RECIPIENT,
}: {
  state: DemoSendState;
  balance: number;
  onAmount: (amount: string) => void;
  inDrawer?: boolean;
  /** The extension's focused pay: starts on the amount with the recipient already known. */
  focused?: boolean;
  who?: DemoRecipient;
}) {
  const { step, typed, lookup, amount, sending } = state;
  const recipient = `@${who.handle}`;
  const platform = SOCIAL_PLATFORMS.find((p) => p.id === who.platform) ?? SOCIAL_PLATFORMS[0];
  const amountNumber = Number(amount || "0");
  const amountText = amount ? commaAmount(amount) : amount;

  return (
    <SendWizardFrame>
      <SendHeaderBar
        left={
          step === "status" ? (
            <FazerReceiptBrand />
          ) : step !== "mode" && !(focused && step === "amount") ? (
            <SendBackButton />
          ) : (
            <SendHeaderSpacer />
          )
        }
        center={
          step === "amount" ? (
            <SendRecipientPill icon={platform.icon}>Paying {recipient}</SendRecipientPill>
          ) : step !== "mode" && step !== "status" ? (
            <SendStepTitle>{step === "social-handle" ? `Pay on ${platform.name}` : STEP_TITLE[step]}</SendStepTitle>
          ) : inDrawer && step === "mode" ? (
            <SendStepTitle>Send</SendStepTitle>
          ) : null
        }
        right={inDrawer ? <SendCloseButton /> : <SendHeaderSpacer />}
      />

      <div className={sendBodyClass(step === "amount", true)}>
        <AnimatePresence mode="wait" initial={step === "status"}>
          {step === "mode" && (
            <motion.div key="step-mode" {...STEP_MOTION} initial={{ opacity: 0, x: -8 }} className="space-y-3 pt-1 flex flex-col flex-1 min-h-0">
              <p className="text-center text-[13px] font-medium text-muted-foreground pb-0.5 xl:hidden">Select recipient</p>
              <SendModeGrid>
                <SendModeOption label="Fazer User">
                  <FazerUserModeLogo />
                </SendModeOption>
                <SendModeOption label="Social Profile">
                  <SendModeLogos items={SOCIAL_TILE_LOGOS} />
                </SendModeOption>
                <SendModeOption label="Crypto Wallet">
                  <SendModeLogos items={CRYPTO_WALLET_TILE_LOGOS} fit="contain" />
                </SendModeOption>
              </SendModeGrid>
            </motion.div>
          )}

          {step === "social-select" && (
            <motion.div key="step-social-select" {...STEP_MOTION} className="space-y-2 pt-1">
              {SOCIAL_PLATFORMS.map((p) => (
                <SocialPlatformOption key={p.id} icon={p.icon} name={p.name} subtitle={p.subtitle} />
              ))}
            </motion.div>
          )}

          {step === "social-handle" && (
            <motion.div key="step-social-handle" {...STEP_MOTION} className="space-y-4 pt-1">
              <SocialRecipientCard tone={lookup === "found" ? "found" : "idle"}>
                {lookup === "loading" ? (
                  <div className="flex items-center gap-3.5 animate-pulse">
                    <div className="size-11 rounded-full bg-muted shrink-0" />
                    <div className="space-y-2 flex-1">
                      <div className="h-3.5 w-28 rounded-full bg-muted" />
                      <div className="h-2.5 w-40 rounded-full bg-muted/70" />
                    </div>
                  </div>
                ) : lookup === "found" ? (
                  <SocialRecipientFound
                    avatar={<Image src={who.avatar} alt="" width={44} height={44} className="size-full rounded-full object-cover" unoptimized />}
                    platformIcon={platform.icon}
                    name={who.name}
                    verified
                    subline={<>{recipient} · {platform.name}</>}
                  />
                ) : (
                  <SocialRecipientSkeleton />
                )}
              </SocialRecipientCard>
              <RecipientHandleField
                label="Recipient Identity"
                prefix={typedById(who.platform) ? null : <RecipientAtPrefix />}
                inputProps={{ type: "text", value: typed, readOnly: true, tabIndex: -1, placeholder: platform.placeholder }}
                checkReady={typed.length > 0}
                checkDisabled={!typed || lookup === "loading"}
                checkLabel={lookup === "loading" ? "Checking…" : "Check"}
              />
            </motion.div>
          )}

          {step === "amount" && (
            <motion.div key="step-amount" {...STEP_MOTION} className="space-y-0 pt-0.5 text-center flex flex-col items-center w-full flex-1 justify-between">
              <div className="flex flex-col items-center justify-center w-full my-auto py-4 sm:py-5">
                <SendAmountDisplay amount={amount} isOverBalance={amountNumber > balance} />
                <div className="relative inline-block mt-4">
                  <SendTokenPill tokenIcon="/brand/usdc-token.svg" chainIcon="/brand/arc.svg">
                    <span>
                      USDC:{" "}
                      <strong className="font-semibold tabular-nums text-foreground">
                        {balance.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </strong>
                    </span>
                  </SendTokenPill>
                </div>
              </div>
              <NumericKeypad
                value={amount}
                onChange={onAmount}
                balance={balance}
                balanceUnits={BigInt(Math.round(balance * 1_000_000))}
                keyboardActive
                className="mt-auto pt-2"
              />
            </motion.div>
          )}

          {step === "review" && (
            <motion.div key="step-review" initial={{ opacity: 0, x: 14 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -14 }} transition={{ duration: 0.11 }} className="space-y-3.5 pt-1">
              <SendReviewCard amount={amountText} token="USDC">
                <SendReviewRow label="To Recipient">
                  <div className="flex items-center gap-2 font-semibold text-[13.5px] text-foreground tracking-[-0.01em]">
                    <Image src={platform.icon} alt="" width={18} height={18} className="size-4.5 object-contain shrink-0" />
                    <span>{recipient}</span>
                  </div>
                </SendReviewRow>
                <SendReviewRow label="Delivery Mode">
                  <span className="text-[13px] font-semibold text-foreground tracking-[-0.01em] whitespace-nowrap text-right">Payment Link</span>
                </SendReviewRow>
                <div className="space-y-2 pt-0.5">
                  <SendReviewFeeRow label="Recipient Receives">
                    <SendReviewAmount>{amountText} USDC</SendReviewAmount>
                  </SendReviewFeeRow>
                  <SendReviewFeeRow label="Network Fee">
                    <SendReviewFree>Free · Sponsored</SendReviewFree>
                  </SendReviewFeeRow>
                  <SendReviewFeeRow label="Fazer Fee">
                    <SendReviewFree>Free · Sponsored</SendReviewFree>
                  </SendReviewFeeRow>
                  <SendReviewTotalRow label="Total Deducted">
                    <SendReviewAmount>{amountText} USDC</SendReviewAmount>
                  </SendReviewTotalRow>
                </div>
              </SendReviewCard>
            </motion.div>
          )}

          {step === "status" && (
            <motion.div key="step-status" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }} className="pt-1 pb-2 text-center">
              <FazerReceiptCard
                showHeader={false}
                title="Successfully Sent"
                subtitle={<>{amountText} USDC sent to {recipient}</>}
                network={{ name: "Arc Network", icon: "/brand/arc-network.svg" }}
                txHash={{ hash: DEMO_TX_HASH, explorerUrl: null, pendingLabel: "Confirming on Arc..." }}
                expandedRows={[
                  { label: "Recipient Received", value: <>{amountText} USDC</> },
                  { label: "Sent to", value: recipient },
                  { label: "Reference ID", value: DEMO_PAYMENT_ID, mono: true },
                ]}
                onDone={() => {}}
                hideActions
              />
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {step === "social-handle" || step === "amount" || step === "review" || step === "status" ? (
        <SendFooterBar>
          {step === "status" ? (
            <FazerReceiptActions onDone={() => {}} />
          ) : step === "review" ? (
            <div className="w-full max-w-sm mx-auto space-y-3 flex flex-col items-center">
              <SendWizardButton wide disabled={sending}>
                {sending ? (
                  <>
                    <RotateCw className="size-4 animate-spin mr-1.5" />
                    <span>Enter Payment PIN…</span>
                  </>
                ) : (
                  <span>Confirm &amp; Send</span>
                )}
              </SendWizardButton>
            </div>
          ) : (
            <SendWizardButton disabled={step === "social-handle" ? lookup !== "found" : !(amountNumber > 0 && amountNumber <= balance)}>
              <span>{step === "amount" ? "Review" : "Next"}</span>
              <ChevronRight className="size-4 ml-1" />
            </SendWizardButton>
          )}
        </SendFooterBar>
      ) : null}
    </SendWizardFrame>
  );
}
