"use client";

import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { useXProfile } from "@/components/recipient";
import { normalizeAmount } from "@/lib/amount";
import { ApiError, apiRequest } from "@/lib/api/client";
import { sendResponse, type Payment, type SendRequest } from "@/lib/api/contract";
import { errorMessage } from "@/lib/api/messages";
import { PasskeyError } from "@/lib/passkey";
import { cleanUsername, linkRecipient, PLATFORM_INFO, PLATFORM_NAMES, type Platform } from "@/lib/platforms";
import { DEFAULT_REFUND_DAYS } from "@/lib/refund-days";
import { ApprovalStopped, useApproval } from "@/lib/use-approval";

/** Where the send is: waiting, sending to Fazer, or waiting on the person's passkey or password. */
type SendPhase = "idle" | "sending" | "passkey" | "password";

/** Why a send stopped, and the one thing to do about it. */
type SendProblem = {
  message: string;
  action?: { label: string; href: string } | { label: string; edit: true };
};

function post(request: SendRequest) {
  return apiRequest("/api/send", sendResponse, { method: "POST", body: JSON.stringify(request) });
}

/** This payment on Fazer's own send page, where the password can approve it, for a wallet drawn inside another site. */
const onFazer = (request: SendRequest) =>
  `/send?${new URLSearchParams({ platform: request.platform ?? "x", to: request.handle, amount: request.amount })}`;

/** What to tell the sender when a send stops, and where to go to fix it. */
function toProblem(error: unknown, request: SendRequest, onAnotherSite: boolean): SendProblem {
  const platform = request.platform ?? "x";
  const handle = request.handle;
  // Inside another site's page only a passkey approves, so without one the payment goes to Fazer's own page.
  const openOnFazer = { label: "Approve it on Fazer", href: onFazer(request) };
  if (error instanceof ApprovalStopped) {
    switch (error.reason) {
      case "passkey_only":
        return { message: "On X, only a passkey approves payments, and you haven't added one. Approve this one on Fazer with your password.", action: openOnFazer };
      case "no_password":
        return { message: "Every payment needs your PIN or a passkey. Set a Payment PIN first.", action: { label: "Set a Payment PIN", href: "/settings#password" } };
      default:
        return { message: error.message };
    }
  }
  if (error instanceof PasskeyError) {
    return onAnotherSite ? { message: `${error.message} You can approve it on Fazer with your password instead.`, action: openOnFazer } : { message: error.message };
  }
  if (!(error instanceof ApiError)) return { message: "Couldn't send. Try again." };
  switch (error.code) {
    case "PASSKEY_NOT_REGISTERED":
      return onAnotherSite
        ? { message: "On X, only a passkey approves payments, and you haven't added one. Approve this one on Fazer with your password.", action: openOnFazer }
        : { message: "Every payment needs a passkey or your Payment PIN.", action: { label: "Add a passkey", href: "/settings#passkeys" } };
    case "PASSKEY_INVALID":
      return { message: "Your passkey didn't check out, so nothing was sent. Try again." };
    case "PASSWORD_LOCKED":
      return { message: error.message };
    case "HANDLE_NOT_FOUND":
      return {
        message: `No ${PLATFORM_NAMES[platform]} account is called @${handle}.`,
        action: { label: `Change the ${PLATFORM_INFO[platform].handleWord}`, edit: true },
      };
    case "OVER_DAILY_LIMIT":
      return { message: error.message, action: { label: "See your limits", href: "/settings" } };
    case "INSUFFICIENT_BALANCE":
      return { message: "You don't have enough USDC for this payment.", action: { label: "Add USDC", href: "/wallet#address" } };
    case "NOT_IMPLEMENTED":
      return { message: "Sending isn't switched on yet. Nothing was sent." };
    default:
      return { message: errorMessage(error, "Couldn't send. Try again.") };
  }
}

/**
 * The money side of sending, shared by the send page and the extension's side panel: who and how much,
 * then the payment and its status. `?to=` or `?handle=`, and `?amount=`, fill it in; an amount that isn't one is
 * ignored. Every payment asks for an approval (403 APPROVAL_REQUIRED on any amount, like Google Pay):
 * the passkey, bound to this exact payment, or the PIN/password (useApproval). `defaultPasskeyAbove`
 * stays "0" so the approval hint shows at any amount. For someone not on Fazer yet, the
 * sender also picks how many days the payment waits before it can come back, and whether a reply on X can
 * claim it (for X accounts only). The recipient is on the platform `?platform=` names (X without one, and
 * nobody for one this site doesn't know: see linkRecipient) until the sender picks another. From the
 * wallet drawn inside another site's page (`onAnotherSite`), Fazer asks for the passkey at any amount, and
 * only the passkey: the password box opens on Fazer's own page instead.
 */
export function useSend(defaultPasskeyAbove: string, { onAnotherSite = false, lookupRecipient = true }: { onAnotherSite?: boolean; lookupRecipient?: boolean } = {}) {
  const params = useSearchParams();
  const linked = linkRecipient(params.get("platform"), params.get("to") ?? params.get("handle"));
  const [platform, setPlatform] = useState<Platform>(() => linked.platform);
  const [handle, setHandle] = useState(() => linked.handle);
  const [checkedHandle, setCheckedHandle] = useState(() => linked.handle);
  const [amount, setAmount] = useState(() => normalizeAmount(params.get("amount") ?? "") ?? "");
  const [refundDays, setRefundDays] = useState(DEFAULT_REFUND_DAYS);
  const [replyClaim, setReplyClaim] = useState(false);
  // One key per payment attempt: resubmitting the same handle and amount reuses it, so it can never pay twice.
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const [step, setStep] = useState<"compose" | "review">("compose");
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<SendProblem | null>(null);
  const [payment, setPayment] = useState<Payment | null>(null);
  const approver = useApproval();
  const phase: SendPhase =
    approver.phase === "idle"
      ? sending
        ? "sending"
        : "idle"
      : approver.phase === "verifying"
        ? "password"
        : approver.phase === "preparing"
          ? "passkey"
          : approver.phase;
  const lookup = useXProfile(lookupRecipient ? checkedHandle : "", platform);
  // Every payment approves, so the approval hint shows at any amount (a 0 threshold).
  const passkeyAbove = defaultPasskeyAbove;
  const normalized = normalizeAmount(amount);

  function change(next: { platform?: Platform; handle?: string; amount?: string; refundDays?: number; replyClaim?: boolean }) {
    const on = next.platform ?? platform;
    if (next.platform !== undefined) {
      setPlatform(next.platform);
      setCheckedHandle("");
      // Some platforms' usernames are lowercase, and claim by reply is only where Fazer reads replies.
      if (next.handle === undefined) setHandle(cleanUsername(next.platform, handle));
      if (!PLATFORM_INFO[next.platform].replyClaims) setReplyClaim(false);
    }
    if (next.handle !== undefined) {
      const cleaned = cleanUsername(on, next.handle);
      setHandle(cleaned);
      if (cleaned !== checkedHandle) setCheckedHandle("");
    }
    if (next.amount !== undefined) setAmount(next.amount);
    if (next.refundDays !== undefined) setRefundDays(next.refundDays);
    if (next.replyClaim !== undefined) setReplyClaim(PLATFORM_INFO[on].replyClaims && next.replyClaim);
    setIdempotencyKey(crypto.randomUUID());
    setProblem(null);
  }

  function checkRecipient(overrideHandle?: string) {
    const target = cleanUsername(platform, overrideHandle ?? handle);
    setCheckedHandle(target);
  }

  async function send() {
    if (!normalized) return;
    const request: SendRequest = {
      platform,
      handle,
      amount: normalized,
      idempotencyKey,
      refundDays,
      replyClaim: PLATFORM_INFO[platform].replyClaims && replyClaim,
    };
    if (onAnotherSite) request.onAnotherSite = true;
    setProblem(null);
    setSending(true);
    try {
      const result = await approver.run({ type: "payment", ...request }, (approval) => post({ ...request, ...approval }));
      setPayment(result.payment);
    } catch (error) {
      // Closing the password box stops the payment, and that needs no explaining.
      if (!(error instanceof ApprovalStopped && error.reason === "cancelled")) setProblem(toProblem(error, request, onAnotherSite));
    } finally {
      setSending(false);
    }
  }

  function startOver() {
    setHandle("");
    setCheckedHandle("");
    setAmount("");
    setRefundDays(DEFAULT_REFUND_DAYS);
    setReplyClaim(false);
    setIdempotencyKey(crypto.randomUUID());
    setProblem(null);
    setPayment(null);
    setStep("compose");
  }

  /** Done with this payment: the same recipient, ready for a new amount. */
  function finish() {
    setAmount("");
    setIdempotencyKey(crypto.randomUUID());
    setProblem(null);
    setPayment(null);
    setStep("compose");
  }

  function retry() {
    // The failed attempt keeps its key; a new attempt needs its own.
    setIdempotencyKey(crypto.randomUUID());
    setPayment(null);
    setStep("review");
  }

  return {
    platform,
    handle,
    checkedHandle,
    amount,
    refundDays,
    replyClaim,
    normalized,
    lookup,
    passkeyAbove,
    step,
    phase,
    problem,
    payment,
    approver,
    change,
    checkRecipient,
    send,
    startOver,
    finish,
    retry,
    review: () => setStep("review"),
    edit: () => {
      setProblem(null);
      setStep("compose");
    },
  };
}
