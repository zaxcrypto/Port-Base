"use client";

import type { PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import { Fingerprint, Loader2 } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FazerReceiptCard, FazerReceiptHeader } from "@/components/fazer-receipt";
import { PinPad } from "@/components/pin-pad";
import { useSession } from "@/components/session";
import { FazerBootScreen } from "@/components/fazer-boot";
import { formatUsdc } from "@/lib/chain";
import { isPinnedExtensionOrigin } from "@/lib/fazer-extension-ids";
import { intentFeeLabels } from "@/lib/fee-display";
import { registryEntryBySymbol } from "@/lib/tokenized-stock-registry";
import { FazerMark3D } from "@/components/wordmark";
import { extensionFetch, invalidateExtensionBalance } from "@/lib/extension-bridge";
import { networkModeHeaders, useNetworkMode } from "@/lib/network-mode-client";
import { useOnAnotherSite } from "@/lib/on-another-site";
import { cancelPasskeyCeremony, PasskeyError, runPasskeyAuthentication } from "@/lib/passkey";
import { typedRecipient, type Platform } from "@/lib/platforms";
import { useInPlainView } from "@/lib/use-in-plain-view";
import {
  VERIFY_RESULT_MESSAGE_TYPE,
  formatCountdown,
  resolveVerificationStartMode,
  type SanitizedVerificationIntent,
  type VerificationMethodSummary,
  type VerifyResultMessage,
} from "@/lib/verification-intent-state";

type IntentData = { intent: SanitizedVerificationIntent; methods: VerificationMethodSummary; receipt?: Partial<VerifyResultMessage> };

function payload(intentId: string, status: VerifyResultMessage["status"], data?: Partial<VerifyResultMessage>): VerifyResultMessage {
  return {
    type: VERIFY_RESULT_MESSAGE_TYPE,
    intentId,
    status,
    txHash: data?.txHash ?? null,
    explorerUrl: data?.explorerUrl ?? null,
    paymentId: data?.paymentId ?? null,
    claimUrl: data?.claimUrl ?? null,
    claimCode: data?.claimCode ?? null,
    route: data?.route ?? null,
    recipientDmStatus: data?.recipientDmStatus ?? null,
    telegramShareUrl: data?.telegramShareUrl ?? null,
  };
}

export function VerifyIntentView({
  intentId,
  surface = "extension",
  claimPassword,
  onResult,
  embedded = false,
  recipientDisplay,
}: {
  intentId: string;
  surface?: "extension" | "telegram" | "mcp";
  claimPassword?: string;
  onResult?: (result: VerifyResultMessage) => void;
  embedded?: boolean;
  /**
   * The server-resolved human-readable recipient label the embedding wizard already verified
   * (`@patluffofficial` for a Discord user ID). Display-only: the payment still settles to the
   * intent's immutable recipient account, and the numeric ID stays visible beside any label.
   */
  recipientDisplay?: string | null;
}) {
  const { session } = useSession();
  const [data, setData] = useState<IntentData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pin, setPin] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pinFallbackNote, setPinFallbackNote] = useState<string | null>(null);
  const [executed, setExecuted] = useState<VerifyResultMessage | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const [manualMode, setManualMode] = useState<"passkey" | "pin" | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [controlsEl, setControlsEl] = useState<HTMLDivElement | null>(null);
  const [networkMode] = useNetworkMode();
  const onAnotherSite = useOnAnotherSite();
  const { plain, covered, unsupported } = useInPlainView(controlsEl, onAnotherSite);
  const blockedByOcclusion = onAnotherSite && !plain;
  const emitted = useRef(false);
  const cancelledRef = useRef(false);
  const pollAbortRef = useRef<AbortController | null>(null);
  const verificationAbortRef = useRef<AbortController | null>(null);
  const occluded = useRef(blockedByOcclusion);
  useLayoutEffect(() => { occluded.current = blockedByOcclusion; }, [blockedByOcclusion]);
  const webAuthnOk = typeof window !== "undefined" && typeof window.PublicKeyCredential !== "undefined";
  const smartMode = useMemo(
    () => (data ? resolveVerificationStartMode(data.methods, webAuthnOk) : "setup"),
    [data, webAuthnOk],
  );
  const mode = manualMode ?? smartMode;

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    pollAbortRef.current = controller;
    void extensionFetch(`/api/verify/intents/${encodeURIComponent(intentId)}`, { cache: "no-store", headers: networkModeHeaders(undefined, networkMode), signal: controller.signal })
      .then(async (res) => {
        const body = (await res.json().catch(() => null)) as IntentData & { error?: { message?: string } };
        if (!active) return;
        if (!res.ok || !body.intent || !body.methods) setLoadError(body.error?.message ?? "Verification link is unavailable.");
        else setData(body);
      })
      .catch(() => active && !controller.signal.aborted && setLoadError("Connection error. Please try again."))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
      controller.abort();
      if (pollAbortRef.current === controller) pollAbortRef.current = null;
    };
  }, [intentId, session.status, networkMode]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const emitResult = useCallback((result: VerifyResultMessage) => {
    if (emitted.current) return;
    emitted.current = true;
    onResult?.(result);
    if (!onResult && window.parent !== window) {
      const ancestor = window.location.ancestorOrigins?.[0];
      if (ancestor === window.location.origin || isPinnedExtensionOrigin(ancestor)) {
        window.parent.postMessage(result, ancestor);
      }
    }
    if (window.opener && window.opener !== window) window.opener.postMessage(result, window.location.origin);
    const telegram = (window as unknown as { Telegram?: { WebApp?: { close?: () => void } } }).Telegram;
    if (!onResult && (surface === "telegram" || telegram?.WebApp?.close)) window.setTimeout(() => telegram?.WebApp?.close?.(), 1200);
    else if (window.opener !== null && !onResult) window.setTimeout(() => window.close(), 1200);
  }, [onResult, surface]);

  useEffect(() => {
    if (data?.intent.status === "executed" && data.intent.txHash) {
      const result = payload(intentId, "executed", { ...data.receipt, txHash: data.intent.txHash, explorerUrl: data.intent.explorerUrl });
      const timer = setTimeout(() => { setExecuted(result); emitResult(result); }, 0);
      return () => clearTimeout(timer);
    }
    if (data?.intent.status !== "verifying") return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let attempts = 0;
    const check = async () => {
      try {
        if (!document.hidden) {
          const controller = new AbortController();
          pollAbortRef.current = controller;
          const response = await extensionFetch(`/api/verify/intents/${encodeURIComponent(intentId)}`, { cache: "no-store", headers: networkModeHeaders(undefined, networkMode), signal: controller.signal });
          if (pollAbortRef.current === controller) pollAbortRef.current = null;
          if (response.ok && active) {
            const next = await response.json() as IntentData;
            if (active && next.intent && next.methods) setData(next);
          }
        }
      } catch {
        if (active && !cancelledRef.current) setError("Checking payment status. Do not submit another payment.");
      } finally {
        if (active && !cancelledRef.current) timer = setTimeout(() => void check(), Math.min(8_000, 1_000 * 2 ** Math.min(attempts++, 3)));
      }
    };
    timer = setTimeout(() => void check(), 900);
    return () => { active = false; clearTimeout(timer); pollAbortRef.current?.abort(); };
  }, [data?.intent.status, data?.intent.txHash, data?.intent.explorerUrl, data?.receipt, emitResult, intentId, networkMode]);

  const execute = useCallback(async (body: Record<string, unknown>) => {
    if (verifying || cancelledRef.current || occluded.current) return;
    verificationAbortRef.current?.abort();
    const controller = new AbortController();
    verificationAbortRef.current = controller;
    setVerifying(true);
    setError(null);
    let handedOff = false;
    try {
      const res = await extensionFetch(`/api/verify/intents/${encodeURIComponent(intentId)}/execute`, {
        method: "POST",
        headers: networkModeHeaders({ "content-type": "application/json" }, networkMode),
        body: JSON.stringify({ ...body, ...(claimPassword ? { claimPassword } : {}) }),
        signal: controller.signal,
      });
      const json = (await res.json().catch(() => null)) as (Partial<VerifyResultMessage> & { error?: { message?: string } }) | null;
      if (cancelledRef.current) return;
      if (res.ok && onResult && Boolean(json?.paymentId || json?.txHash)) {
        const result = payload(intentId, "executed", json ?? undefined);
        handedOff = true;
        setExecuted(result);
        invalidateExtensionBalance(networkMode);
        emitResult(result);
        return;
      }
      if (res.ok && (json?.status as string) === "verifying") {
        setData((current) => current ? { ...current, intent: { ...current.intent, status: "verifying" } } : current);
        setPin("");
        return;
      }
      if (!res.ok || json?.status !== "executed" || !json.txHash) {
        setError(json?.error?.message ?? "Verification failed. Please try again.");
        setPin("");
        return;
      }
      const result = payload(intentId, "executed", json);
      handedOff = true;
      setExecuted(result);
      invalidateExtensionBalance(networkMode);
      emitResult(result);
    } catch {
      if (cancelledRef.current) return;
      setError("Checking payment status. Do not submit another payment.");
      setData((current) => current ? { ...current, intent: { ...current.intent, status: "verifying" } } : current);
      setPin("");
    } finally {
      if (verificationAbortRef.current === controller) verificationAbortRef.current = null;
      if (!handedOff && !cancelledRef.current) setVerifying(false);
    }
  }, [verifying, claimPassword, emitResult, intentId, networkMode, onResult]);

  const executePin = useCallback((enteredPin: string) => {
    void execute({ method: "pin", pin: enteredPin });
  }, [execute]);

  const verifyPasskey = useCallback(async () => {
    if (verifying || cancelledRef.current || blockedByOcclusion) return;
    verificationAbortRef.current?.abort();
    const controller = new AbortController();
    verificationAbortRef.current = controller;
    setVerifying(true);
    setError(null);
    try {
      const assertion = await runPasskeyAuthentication(async () => {
        const optRes = await extensionFetch(`/api/verify/intents/${encodeURIComponent(intentId)}/passkey`, {
          method: "POST",
          headers: networkModeHeaders({ "content-type": "application/json" }, networkMode),
          body: JSON.stringify({}),
          signal: controller.signal,
        });
        const optBody = (await optRes.json().catch(() => null)) as {
          options?: PublicKeyCredentialRequestOptionsJSON;
          error?: { message?: string };
        } | null;
        if (!optRes.ok || !optBody?.options) throw new PasskeyError("failed", optBody?.error?.message ?? "Could not start passkey check.");
        if (cancelledRef.current) throw new PasskeyError("cancelled", "The passkey check was cancelled or timed out.");
        return optBody.options;
      }, "Preparing passkey...");
      if (cancelledRef.current) return;
      await execute({ method: "passkey", assertion });
    } catch (err) {
      if (cancelledRef.current) return;
      if (data?.methods.hasPin) {
        setPin("");
        setError(null);
        setPinFallbackNote("Use your 6-digit Payment PIN below.");
        setManualMode("pin");
      } else {
        setError(err instanceof PasskeyError ? err.message : "Passkey verification failed. Please try again.");
      }
    } finally {
      if (verificationAbortRef.current === controller) verificationAbortRef.current = null;
      setVerifying(false);
    }
  }, [verifying, blockedByOcclusion, data?.methods.hasPin, execute, intentId, networkMode]);

  const cancel = () => {
    if (cancelledRef.current) return;
    cancelledRef.current = true;
    setVerifying(false);
    setCancelling(true);
    cancelPasskeyCeremony();
    pollAbortRef.current?.abort();
    verificationAbortRef.current?.abort();
    verificationAbortRef.current = null;
    setPin("");
    setError(null);
    void extensionFetch(`/api/verify/intents/${encodeURIComponent(intentId)}/cancel`, {
      method: "POST",
      headers: networkModeHeaders(undefined, networkMode),
      keepalive: true,
    }).catch(() => {});
    if (embedded || onResult) {
      emitResult(payload(intentId, "cancelled"));
      return;
    }
    setCancelled(true);
    emitResult(payload(intentId, "cancelled"));
  };


  if (session.status === "loading" || loading) {
    return <FazerBootScreen embedded={embedded} label="Preparing For Verification" />;
  }

  if (session.status === "signed-out" || session.status === "unavailable") {
    return (
      <div data-verify-view className={embedded ? "flex h-full min-h-0 w-full flex-1 flex-col justify-center overflow-y-auto no-scrollbar px-4 py-3" : "mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center px-5 py-8"}>
        <div className="surface rounded-[28px] p-6 text-center space-y-4">
          <FazerMark3D className="w-12 mx-auto" />
          <h1 className="text-[18px] font-semibold tracking-tight text-foreground">Sign in to verify payment</h1>
          <a href={`/sign-in?next=${encodeURIComponent(`/verify/${intentId}`)}`} className="inline-flex h-11 w-full items-center justify-center rounded-full bg-theme-btn text-white text-[14px] font-semibold transition-all hover:brightness-110 active:scale-[0.98]">Sign in to Fazer</a>
        </div>
      </div>
    );
  }

  const intent = data?.intent;
  // What the sender verifies they are paying: the embedding wizard's server-resolved label when it
  // is known (`@patluffofficial` for a Discord user ID), the immutable typed recipient otherwise.
  // Display-only - settlement always uses the intent's recipient account ID, never this label.
  const recipientLabel = recipientDisplay ?? (intent ? typedRecipient(intent.recipientPlatform as Platform, intent.recipientHandleOrAddress) : null);
  const feeLabels = intent
    ? intentFeeLabels(intent, networkMode, intent.asset === "USDC" ? 6 : intent.asset === "ETH" ? 18 : (registryEntryBySymbol(intent.asset)?.decimals ?? 6))
    : { network: "", fazer: "" };
  const remainingMs = intent ? new Date(intent.expiresAt).getTime() - nowMs : 0;

  return (
    <div data-verify-view className={embedded ? "flex h-full min-h-0 w-full flex-1 flex-col overflow-y-auto no-scrollbar" : "mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center px-5 py-8"}>
      <div className={embedded ? "mx-auto flex w-full max-w-sm flex-1 flex-col px-5 pt-2 pb-[max(18px,env(safe-area-inset-bottom))]" : "space-y-4"}>
        <div className="flex items-center justify-between pt-0.5 shrink-0">
          {executed ? (
            <FazerReceiptHeader onClose={onResult ? () => emitResult(executed) : undefined} />
          ) : (
            <>
              <div className="flex items-center gap-2.5"><FazerMark3D className={embedded ? "w-7" : "w-10"} /><h1 className="text-[18px] font-semibold tracking-tight text-foreground">Verify Payment</h1></div>
              {intent ? <span className="rounded-full bg-muted px-2.5 py-1 text-[12px] font-medium fazer-num text-muted-foreground">{formatCountdown(remainingMs)}</span> : null}
            </>
          )}
        </div>
        {loadError || !intent ? (
          <>
            <div className={embedded ? "my-auto w-full" : undefined}>
              <div className="surface rounded-[24px] p-5 text-center text-[14px] text-muted-foreground">{loadError ?? "Verification link is unavailable."}</div>
            </div>
            {embedded ? <div className="h-4 shrink-0" /> : null}
          </>
        ) : executed ? (
          <>
            <div className={embedded ? "my-auto w-full" : undefined}>
              <div className="surface rounded-[24px] p-5">
                <FazerReceiptCard
                  showHeader={false}
                  status={executed.txHash || executed.explorerUrl ? "confirmed" : "pending"}
                  title="Successfully Sent"
                  subtitle={<>{intent.amount} {intent.asset} sent to {recipientLabel}</>}
                  network={{ name: networkMode === "testnet" ? "Arc Testnet" : "Base", icon: networkMode === "testnet" ? "/brand/arc-network.svg" : "/brand/base.svg" }}
                  networkFee={feeLabels.network}
                  fazerFee={feeLabels.fazer}
                  txHash={{ hash: executed.txHash, explorerUrl: executed.explorerUrl, pendingLabel: "Verifying on-chain..." }}
                  expandedRows={[
                    { label: "Recipient Received", value: <>{intent.amount} {intent.asset}</> },
                    { label: "Sent to", value: <>{recipientLabel}</> },
                    ...(executed.claimCode ? [{ label: "Code", value: executed.claimCode, copyValue: executed.claimCode, mono: true }] : []),
                    { label: "Timestamp", value: new Date().toLocaleString() },
                    ...(executed.paymentId ? [{ label: "Reference ID", value: executed.paymentId, copyValue: executed.paymentId, mono: true }] : []),
                  ]}
                  claimLink={executed.claimUrl ? { url: executed.claimUrl, telegramShareUrl: executed.telegramShareUrl } : undefined}
                  onDone={() => emitResult(executed)}
                />
              </div>
            </div>
            {embedded ? <div className="h-4 shrink-0" /> : null}
          </>
        ) : intent.status === "verifying" ? (
          <>
            <div className={embedded ? "my-auto w-full" : undefined}>
              <div role="status" className="surface rounded-[24px] p-5 text-center text-[14px] text-muted-foreground flex items-center justify-center gap-2">
                <Loader2 className="size-4 animate-spin text-primary shrink-0" aria-hidden="true" />
                <span>Confirming payment on-chain...</span>
              </div>
            </div>
            {embedded ? <div className="h-4 shrink-0" /> : null}
          </>
        ) : cancelled || intent.status !== "pending" || remainingMs <= 0 ? (
          <>
            <div className={embedded ? "my-auto w-full" : undefined}>
              <div className="surface rounded-[24px] p-5 text-center text-[14px] text-muted-foreground">
                {cancelled || intent.status === "cancelled" ? "Payment verification cancelled." : intent.status === "failed" ? intent.errorMessage ?? "Payment failed." : "This verification link is no longer active."}
              </div>
            </div>
            {embedded ? <div className="h-4 shrink-0" /> : null}
          </>
        ) : (
          <>
            {!embedded ? (
              <div className="surface rounded-[24px] p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-3 text-[13px]">
                  <span className="text-muted-foreground">Recipient</span>
                  <span className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
                    <Image src={`/brand/${intent.recipientPlatform}.svg`} alt="" width={20} height={20} className="size-5" />
                    <span className="truncate min-w-0">{recipientLabel}</span>
                  </span>
                </div>
                <div className="flex items-center justify-between text-[13px]"><span className="text-muted-foreground">Amount</span><span className="font-semibold fazer-num text-foreground">{intent.amount} {intent.asset}</span></div>
                <div className="flex items-center justify-between text-[13px]"><span className="text-muted-foreground">Fee</span><span className="text-foreground font-medium">{networkMode === "mainnet" ? feeLabels.fazer : feeLabels.network === "Free · Sponsored" ? "Free - Sponsored" : feeLabels.network}</span></div>
                <div className="h-px bg-border" />
                <div className="flex items-center justify-between text-[13px]"><span className="text-muted-foreground">Total Deducted</span><span className="font-bold fazer-num text-foreground">{formatUsdc(BigInt(intent.quotedDebitUnits))} {intent.asset}</span></div>
              </div>
            ) : null}
            <div className={embedded ? (mode === "pin" ? "mt-auto w-full pt-4" : "my-auto w-full py-4") : "space-y-2.5"}>
              <div ref={setControlsEl} data-verification-controls>
                {mode === "setup" ? (
                  <div className="space-y-4 py-4 text-center">
                    <h2 className="text-[19px] font-semibold tracking-[-0.02em] text-foreground">Set Up Verification</h2>
                    <Link href="/settings#login-protection" target={onAnotherSite ? "_blank" : undefined} rel={onAnotherSite ? "noopener" : undefined} className="inline-flex h-11 w-full items-center justify-center rounded-full bg-theme-btn text-white text-[14px] font-semibold transition-all hover:brightness-110 active:scale-[0.98]">Set up Payment PIN or Passkey</Link>
                  </div>
                ) : mode === "passkey" ? (
                  <div className="space-y-3.5 py-4">
                    <h2 className="text-center text-[19px] font-semibold tracking-[-0.02em] text-foreground">Verify Your Payment</h2>
                    <button type="button" disabled={verifying || cancelling || blockedByOcclusion} onClick={() => void verifyPasskey()} className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-full bg-theme-btn text-white text-[14px] font-semibold transition-all hover:brightness-110 active:scale-[0.98] disabled:opacity-45 cursor-pointer">
                      {verifying ? <Loader2 className="size-4 animate-spin" /> : <Fingerprint className="size-4" />}
                      <span>{verifying ? "Verifying..." : "Verify with Passkey"}</span>
                    </button>
                    {data.methods.hasPin ? <button type="button" onClick={() => { setManualMode("pin"); setPin(""); setError(null); }} className="w-full text-center text-[13px] font-medium text-muted-foreground transition-colors hover:text-foreground cursor-pointer">Use 6-digit Payment PIN instead</button> : null}
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <h2 className="text-center text-[19px] font-semibold tracking-[-0.02em] text-foreground">Enter Your Fazer PIN</h2>
                    {pinFallbackNote ? <p className="text-center text-[12.5px] text-muted-foreground">{pinFallbackNote}</p> : null}
                    <PinPad value={pin} onChange={(value) => { setPin(value); if (value) setError(null); }} onComplete={executePin} onEscape={() => cancel()} error={error} busyLabel={verifying ? "Verifying PIN..." : null} disabled={verifying || cancelling || blockedByOcclusion} />
                    {data.methods.hasPasskey && webAuthnOk ? <button type="button" onClick={() => { setManualMode("passkey"); setError(null); }} className="w-full pt-0.5 text-center text-[13px] font-medium text-muted-foreground transition-colors hover:text-foreground cursor-pointer">Use Passkey instead</button> : null}
                  </div>
                )}
              </div>
              {covered ? <p role="status" className="mt-2 rounded-2xl border border-border bg-muted/60 px-3.5 py-2 text-center text-[12px] text-foreground">Something is covering the verification window.</p> : null}
              {unsupported ? (
                <div role="status" className="mt-2 space-y-2.5 rounded-2xl border border-border bg-muted/60 px-3.5 py-3 text-center">
                  <p className="text-[12px] text-foreground">This browser can&apos;t prove the verification window is uncovered, so it stays locked here.</p>
                  <a
                    href={`/verify/${encodeURIComponent(intentId)}`}
                    target="_blank"
                    rel="noopener"
                    className="inline-flex h-10 w-full items-center justify-center rounded-full bg-theme-btn text-white text-[13px] font-semibold transition-all hover:brightness-110 active:scale-[0.98]"
                  >
                    Continue on Fazer
                  </a>
                </div>
              ) : null}
              {error && mode !== "pin" ? <p role="alert" className="mt-2 text-center text-[13px] font-medium text-destructive">{error}</p> : null}
            </div>
            <button type="button" disabled={cancelling} onClick={() => cancel()} className={embedded ? "mt-3 w-full shrink-0 py-1.5 text-center text-[14px] font-medium text-muted-foreground transition-colors hover:text-foreground cursor-pointer" : "w-full shrink-0 py-1.5 text-center text-[14px] font-medium text-muted-foreground transition-colors hover:text-foreground cursor-pointer"}>Cancel</button>
          </>
        )}
      </div>
    </div>
  );
}
