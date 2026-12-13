"use client";

import type { PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import { motion } from "motion/react";
import { ArrowLeft, ChevronRight, Fingerprint, KeyRound, Loader2, ShieldCheck, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { DrawerPortal } from "@/components/drawer-shell";
import { PinPad } from "@/components/pin-pad";
import { FazerMark3D } from "@/components/wordmark";
import { Skeleton } from "@/components/ui/skeleton";
import type { MfaActionScope } from "@/lib/mfa";
import { notifyMfaStepUpView, subscribeMfaStepUp, type MfaStepUpRequest } from "@/lib/mfa-step-up-bus";
import { useOnAnotherSite } from "@/lib/on-another-site";
import { useInPlainView } from "@/lib/use-in-plain-view";
import { cancelPasskeyCeremony, isPasskeyCeremonyInFlight, PasskeyError, runPasskeyAuthentication } from "@/lib/passkey";
import {
  getCachedPlatformPasskeySupport,
  getCachedTwoFactorStatus,
  initialMfaMethodView,
  probePlatformPasskeySupport,
  refreshTwoFactorStatus,
  resolveStepUpMethodsForScope,
  type ActiveMfaMethod,
} from "@/lib/use-two-factor-status";

// "passkey-required" is the framed-direct-send hard block: the user has no passkey, and no
// weaker factor may be offered inside another site's frame - the only way forward is top-level.
type ModalView = "loading" | "choose" | "passkey-required" | ActiveMfaMethod;

function initialEnrolledSnapshot(actionScope: MfaActionScope): ActiveMfaMethod[] | null {
  const cached = getCachedTwoFactorStatus();
  const platform = getCachedPlatformPasskeySupport();
  if (!cached || platform === null) return null;
  return resolveStepUpMethodsForScope(
    {
      totp: cached.totpConfigured,
      passkey: cached.hasPasskey,
      pin: cached.hasPin === true,
      password: cached.hasSecurityPassword,
    },
    platform,
    actionScope,
  );
}

export function MfaStepUpModal({
  isOpen,
  actionScope,
  title,
  passkeyOnly = false,
  onVerified,
  onCancel,
}: {
  isOpen: boolean;
  actionScope: MfaActionScope;
  title?: string;
  passkeyOnly?: boolean;
  onVerified: (token: string) => void;
  onCancel: () => void;
}) {
  const [enrolled, setEnrolled] = useState<ActiveMfaMethod[] | null>(null);
  const [view, setView] = useState<ModalView>("loading");
  const [code, setCode] = useState("");
  const [pin, setPin] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [passkeyFallbackNote, setPasskeyFallbackNote] = useState<string | null>(null);
  const [wasOpen, setWasOpen] = useState(false);
  const passkeyAutoStarted = useRef(false);
  const verificationGeneration = useRef(0);
  const verificationAbortRef = useRef<AbortController | null>(null);
  const [passkeyAttempted, setPasskeyAttempted] = useState(false);
  const onAnotherSite = useOnAnotherSite();
  const [sheetEl, setSheetEl] = useState<HTMLDivElement | null>(null);
  const { plain: sheetPlain, covered: sheetCovered } = useInPlainView(sheetEl, isOpen && onAnotherSite);
  const blockedByOcclusion = onAnotherSite && !sheetPlain;

  // Seed synchronously on frame 1 from cached session/2FA state (0ms delay, zero flicker).
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen);
    if (isOpen) {
      setCode("");
      setPin("");
      setPassword("");
      setError(null);
      setPasskeyFallbackNote(null);
      setPasskeyAttempted(false);
      const snap = initialEnrolledSnapshot(actionScope);
      const constrained = passkeyOnly && snap ? snap.filter((method) => method === "passkey") : snap;
      setEnrolled(constrained);
      if (passkeyOnly && constrained && !constrained.includes("passkey")) {
        setView("passkey-required");
      } else {
        const v = initialMfaMethodView(constrained);
        setView(v === "empty" ? "choose" : v);
      }
    }
  }

  // Only fetch if not yet hydrated on cold mount; NEVER overwrite an already-displayed view mid-modal.
  useEffect(() => {
    if (!isOpen || enrolled !== null) return;
    let active = true;
    void Promise.all([refreshTwoFactorStatus(), probePlatformPasskeySupport()]).then(([status, platform]) => {
      if (!active) return;
      const list = resolveStepUpMethodsForScope(
        {
          totp: status?.totpConfigured ?? false,
          passkey: status?.hasPasskey === true,
          pin: status?.hasPin === true,
          password: status?.hasSecurityPassword === true,
        },
        platform,
        actionScope,
      );
      const constrained = passkeyOnly ? list.filter((method) => method === "passkey") : list;
      setEnrolled(constrained);
      if (passkeyOnly && !constrained.includes("passkey")) {
        setView("passkey-required");
      } else {
        const v = initialMfaMethodView(constrained);
        setView(v === "empty" ? "choose" : v);
      }
    });
    return () => {
      active = false;
    };
  }, [isOpen, enrolled, actionScope, passkeyOnly]);

  // Publish the live view so dimmed surfaces behind the sheet (send review button and the
  // like) phrase their waiting copy after the method actually in use, passkey fallback included.
  useEffect(() => {
    notifyMfaStepUpView(isOpen ? view : null);
  }, [isOpen, view]);

  // Closing starts a new generation, so a late passkey, PIN, or TOTP answer from
  // a sheet the person already left can never repaint or complete the next one.
  useEffect(() => {
    if (isOpen) return;
    verificationGeneration.current += 1;
    cancelPasskeyCeremony();
    verificationAbortRef.current?.abort();
    verificationAbortRef.current = null;
  }, [isOpen]);

  // A replaced or unmounted sheet is a cancellation too: stop the network and passkey work and
  // invalidate every callback still holding this generation.
  useEffect(() => {
    return () => {
      verificationGeneration.current += 1;
      cancelPasskeyCeremony();
      verificationAbortRef.current?.abort();
      verificationAbortRef.current = null;
    };
  }, []);

  const beginVerification = useCallback(() => {
    verificationGeneration.current += 1;
    verificationAbortRef.current?.abort();
    const controller = new AbortController();
    verificationAbortRef.current = controller;
    return { generation: verificationGeneration.current, controller };
  }, []);

  const finishVerification = useCallback((controller: AbortController) => {
    if (verificationAbortRef.current === controller) verificationAbortRef.current = null;
  }, []);

  const cancelVerification = useCallback(() => {
    verificationGeneration.current += 1;
    cancelPasskeyCeremony();
    verificationAbortRef.current?.abort();
    verificationAbortRef.current = null;
    setBusy(false);
    setError(null);
    setPasskeyFallbackNote(null);
    setCode("");
    setPin("");
    setPassword("");
    onCancel();
  }, [onCancel]);

  const verifyPasskey = useCallback(async () => {
    if (busy || blockedByOcclusion || isPasskeyCeremonyInFlight()) return;
    const { generation, controller } = beginVerification();
    const isCurrent = () => generation === verificationGeneration.current;
    setBusy(true);
    setError(null);
    try {
      let assertion;
      try {
        assertion = await runPasskeyAuthentication(async () => {
          const optRes = await fetch("/api/auth/2fa/verify/passkey/options", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ mode: "step-up", actionScope }),
            signal: controller.signal,
          });
          const optBody = (await optRes.json().catch(() => null)) as {
            options?: PublicKeyCredentialRequestOptionsJSON;
            error?: { message?: string };
          } | null;
          if (!optRes.ok || !optBody?.options) {
            throw new PasskeyError("failed", optBody?.error?.message ?? "Could not start passkey check.");
          }
          if (!isCurrent()) throw new PasskeyError("cancelled", "The passkey check was cancelled or timed out.");
          return optBody.options;
        }, "Preparing passkey...");
      } catch (err) {
        if (!isCurrent()) return;
        const pkErr = err instanceof PasskeyError ? err : null;
        // Smart WebView / Passkey Fallback: if Passkey is unsupported or immediately fails/dismisses
        // and the user has a 6-Digit PIN, switch cleanly to the interactive PIN view with a subtle,
        // non-blocking note - leaving the numpad 100% unlocked and ready to type.
        if (pkErr && enrolled?.includes("pin")) {
          setPin("");
          setError(null);
          setPasskeyFallbackNote(
            pkErr.reason === "cancelled"
              ? "Passkey dismissed - enter your 6-digit PIN instead."
              : "Passkey unavailable here - enter your 6-digit PIN instead.",
          );
          setView("pin");
          return;
        }
        setError(pkErr ? pkErr.message : "Connection error. Please try again.");
        return;
      }

      if (!isCurrent()) return;
      const verRes = await fetch("/api/auth/2fa/verify/passkey", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "step-up", actionScope, assertion }),
        signal: controller.signal,
      });
      const verBody = (await verRes.json().catch(() => null)) as {
        stepUpToken?: string;
        error?: { message?: string };
      } | null;
      if (!isCurrent()) return;
      if (!verRes.ok || !verBody?.stepUpToken) {
        setError(verBody?.error?.message ?? "Passkey verification failed.");
        return;
      }
      onVerified(verBody.stepUpToken);
    } catch {
      if (isCurrent()) setError("Connection error. Please try again.");
    } finally {
      finishVerification(controller);
      if (isCurrent()) {
        setBusy(false);
        setPasskeyAttempted(true);
      }
    }
  }, [actionScope, busy, blockedByOcclusion, enrolled, onVerified, beginVerification, finishVerification]);

  // Re-arm the one-shot passkey auto-start guard each time the modal opens.
  useEffect(() => {
    if (isOpen) passkeyAutoStarted.current = false;
  }, [isOpen]);

  // Smart default: when the modal opens straight into Passkey, fire the OS prompt immediately
  // while the click gesture that opened the modal is still active. Cancelling the prompt keeps
  // the modal open on a "Try Passkey again" button - it never kills the transfer flow.
  useEffect(() => {
    if (!isOpen || view !== "passkey" || blockedByOcclusion || passkeyAutoStarted.current || isPasskeyCeremonyInFlight()) return;
    passkeyAutoStarted.current = true;
    void verifyPasskey();
  }, [isOpen, view, blockedByOcclusion, verifyPasskey]);

  const verifyPin = useCallback(
    async (enteredPin: string) => {
      if (busy || blockedByOcclusion) return;
      const { generation, controller } = beginVerification();
      const isCurrent = () => generation === verificationGeneration.current;
      setBusy(true);
      setError(null);
      try {
        const res = await fetch("/api/auth/2fa/verify/pin", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mode: "step-up", actionScope, pin: enteredPin }),
          signal: controller.signal,
        });
        const body = (await res.json().catch(() => null)) as {
          stepUpToken?: string;
          error?: { message?: string };
        } | null;
        if (!isCurrent()) return;
        if (!res.ok || !body?.stepUpToken) {
          setError(body?.error?.message ?? "Incorrect PIN. Try again.");
          setPin("");
          return;
        }
        onVerified(body.stepUpToken);
      } catch {
        if (isCurrent()) {
          setError("Connection error. Please try again.");
          setPin("");
        }
      } finally {
        finishVerification(controller);
        if (isCurrent()) setBusy(false);
      }
    },
    [actionScope, busy, blockedByOcclusion, onVerified, beginVerification, finishVerification],
  );

  const chooseMethod = (method: ActiveMfaMethod) => {
    setError(null);
    setPasskeyFallbackNote(null);
    setPin("");
    setView(method);
    if (method === "passkey") {
      passkeyAutoStarted.current = true;
      void verifyPasskey();
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || blockedByOcclusion) return;
    if (view === "passkey") {
      await verifyPasskey();
      return;
    }
    if (view !== "totp" && view !== "password") return;

    const { generation, controller } = beginVerification();
    const isCurrent = () => generation === verificationGeneration.current;
    setBusy(true);
    setError(null);
    try {
      const url = view === "totp" ? "/api/auth/2fa/verify/totp" : "/api/auth/2fa/verify/password";
      const payload =
        view === "totp"
          ? { mode: "step-up", actionScope, code: code.trim() }
          : { mode: "step-up", actionScope, password };

      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const body = (await res.json().catch(() => null)) as {
        stepUpToken?: string;
        error?: { message?: string };
      } | null;
      if (!isCurrent()) return;
      if (!res.ok || !body?.stepUpToken) {
        setError(body?.error?.message ?? "Verification failed. Please try again.");
        return;
      }
      onVerified(body.stepUpToken);
    } catch {
      if (isCurrent()) setError("Connection error. Please try again.");
    } finally {
      finishVerification(controller);
      if (isCurrent()) setBusy(false);
    }
  };

  const canSubmit =
    view === "passkey" ||
    (view === "totp" && code.replace(/\D/g, "").length === 6) ||
    (view === "password" && password.length >= 1);

  const hasMultiple = (enrolled?.length ?? 0) >= 2;

  return (
    <DrawerPortal isOpen={isOpen} onClose={cancelVerification} zIndex="z-[150]">
      <motion.div
        ref={setSheetEl}
        role="dialog"
        aria-modal="true"
        aria-label={title ?? "Confirm with 2FA"}
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
        className="relative z-10 flex w-full max-w-lg transform-gpu flex-col overflow-hidden rounded-t-[28px] border-t border-border bg-card shadow-2xl"
      >
        <div className="mx-auto mt-3 h-1.5 w-11 shrink-0 rounded-full bg-muted-foreground/25" aria-hidden="true" />
        {sheetCovered ? (
          <p className="mx-5 mb-2 rounded-2xl border border-border bg-muted/60 px-3.5 py-2 text-center text-[12px] text-foreground">
            Something is covering the verification window.
          </p>
        ) : null}

        <div className="flex items-center justify-between px-5 sm:px-6 pt-3.5 pb-2">
          {view !== "choose" && view !== "loading" && hasMultiple ? (
            <button
              type="button"
              onClick={() => {
                setView("choose");
                setError(null);
              }}
              disabled={busy}
              aria-label="Choose another method"
              className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
            >
              <ArrowLeft className="size-4 stroke-[2.2]" />
            </button>
          ) : (
            <div className="size-8 shrink-0" />
          )}
          <div className="flex min-w-0 items-center justify-center gap-2.5">
            <FazerMark3D className="w-7 shrink-0" />
            <h2 className="text-center text-[17px] font-semibold tracking-tight text-foreground sm:text-[18px]">
              {title ?? "2FA Verification"}
            </h2>
          </div>
          <button
            type="button"
            onClick={cancelVerification}
            aria-label="Close"
            className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
          >
            <X className="size-4" />
          </button>
        </div>

        {view === "loading" ? (
          <div className="p-5 sm:p-6 pb-[max(24px,env(safe-area-inset-bottom))] space-y-3">
            <Skeleton className="h-4 w-48 mx-auto rounded-full bg-muted" />
            <Skeleton className="h-12 w-full rounded-2xl bg-muted/80" />
            <Skeleton className="h-12 w-full rounded-2xl bg-muted/80" />
          </div>
        ) : view === "choose" ? (
          <div className="p-5 sm:p-6 pb-[max(24px,env(safe-area-inset-bottom))] space-y-3">
            {enrolled?.length === 0 ? (
              <p className="text-[13.5px] text-muted-foreground text-center text-pretty">
                None of your enrolled 2FA methods can verify on this device. Open Fazer where your
                passkey or authenticator is available, then try again.
              </p>
            ) : (
              <p className="text-[13.5px] text-muted-foreground text-center">
                Choose how to verify this action.
              </p>
            )}
            <div className="space-y-2.5">
              {enrolled?.includes("passkey") && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => chooseMethod("passkey")}
                  className="w-full h-13 px-4 rounded-2xl bg-white text-neutral-900 border border-black/10 hover:bg-neutral-50 dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:hover:bg-[#1a1e27] flex items-center justify-between transition-all active:scale-[0.99] cursor-pointer"
                >
                  <span className="flex items-center gap-3 font-semibold text-[14.5px]">
                    <Fingerprint className="size-4.5 text-foreground/80 shrink-0" />
                    <span>Verify with Passkey</span>
                  </span>
                  <ChevronRight className="size-4 text-muted-foreground shrink-0" />
                </button>
              )}
              {enrolled?.includes("totp") && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => chooseMethod("totp")}
                  className="w-full h-13 px-4 rounded-2xl bg-white text-neutral-900 border border-black/10 hover:bg-neutral-50 dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:hover:bg-[#1a1e27] flex items-center justify-between transition-all active:scale-[0.99] cursor-pointer"
                >
                  <span className="flex items-center gap-3 font-semibold text-[14.5px]">
                    <ShieldCheck className="size-4.5 text-foreground/80 shrink-0" />
                    <span>Verify with Google Authenticator</span>
                  </span>
                  <ChevronRight className="size-4 text-muted-foreground shrink-0" />
                </button>
              )}
              {enrolled?.includes("pin") && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => chooseMethod("pin")}
                  className="w-full h-13 px-4 rounded-2xl bg-white text-neutral-900 border border-black/10 hover:bg-neutral-50 dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:hover:bg-[#1a1e27] flex items-center justify-between transition-all active:scale-[0.99] cursor-pointer"
                >
                  <span className="flex items-center gap-3 font-semibold text-[14.5px]">
                    <KeyRound className="size-4.5 text-foreground/80 shrink-0" />
                    <span>Verify with 6-Digit PIN</span>
                  </span>
                  <ChevronRight className="size-4 text-muted-foreground shrink-0" />
                </button>
              )}
              {enrolled?.includes("password") && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => chooseMethod("password")}
                  className="w-full h-13 px-4 rounded-2xl bg-white text-neutral-900 border border-black/10 hover:bg-neutral-50 dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:hover:bg-[#1a1e27] flex items-center justify-between transition-all active:scale-[0.99] cursor-pointer"
                >
                  <span className="flex items-center gap-3 font-semibold text-[14.5px]">
                    <KeyRound className="size-4.5 text-foreground/80 shrink-0" />
                    <span>Verify with Security Password</span>
                  </span>
                  <ChevronRight className="size-4 text-muted-foreground shrink-0" />
                </button>
              )}
            </div>
          </div>
        ) : view === "passkey-required" ? (
          <div className="p-5 sm:p-6 pb-[max(24px,env(safe-area-inset-bottom))] space-y-4">
            <div className="mx-auto flex size-11 items-center justify-center rounded-full bg-muted/70">
              <Fingerprint className="size-5 text-foreground/80" />
            </div>
            <p className="text-[14px] font-medium text-foreground text-center text-pretty">
              A passkey is required to send inside another site.
            </p>
            <p className="text-[13.5px] text-muted-foreground text-center text-pretty">
              This page is embedded in a site that is not Fazer, so only your passkey can confirm
              a transfer here - nothing typed into a frame can be trusted. Finish on Fazer, or add
              a passkey in Settings first.
            </p>
            <a
              href="/send"
              target="_blank"
              rel="noopener noreferrer"
              className="flex h-12 w-full items-center justify-center gap-1.5 rounded-2xl bg-white text-neutral-900 border border-black/10 hover:bg-neutral-50 dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:hover:bg-[#1a1e27] font-semibold text-[14.5px] transition-all active:scale-[0.99]"
            >
              <span>Continue on Fazer</span>
              <ChevronRight className="size-4 text-muted-foreground" aria-hidden="true" />
            </a>
          </div>
        ) : view === "pin" ? (
          <div className="p-5 sm:p-6 pb-[max(24px,env(safe-area-inset-bottom))] space-y-3">
            <p className="text-[13.5px] text-muted-foreground text-center">
              {busy ? "Verifying your PIN…" : passkeyFallbackNote ?? "Enter your 6-digit Payment PIN."}
            </p>
            <PinPad
              value={pin}
              onChange={(val) => {
                setPin(val);
                if (val.length > 0) setError(null);
              }}
              onComplete={(entered) => void verifyPin(entered)}
              onEscape={cancelVerification}
              error={error}
              disabled={busy || blockedByOcclusion}
              compact
            />
            {hasMultiple ? (
              <div className="flex justify-center pt-1">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setView("choose");
                    setPin("");
                    setError(null);
                  }}
                  className="text-[13px] font-medium text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                >
                  Verify another way
                </button>
              </div>
            ) : null}
          </div>
        ) : (
          <form
            onSubmit={(e) => void handleSubmit(e)}
            className="p-5 sm:p-6 pb-[max(24px,env(safe-area-inset-bottom))] space-y-4"
          >
            <p className="text-[13.5px] text-muted-foreground text-center">
              {view === "passkey"
                ? "Confirm this action with your passkey."
                : view === "totp"
                  ? "Enter the 6-digit code from Google Authenticator."
                  : "Enter your 2FA security password."}
            </p>

            {view === "totp" && (
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                autoFocus
                maxLength={6}
                placeholder="000000"
                value={code}
                onChange={(e) => {
                  setCode(e.target.value.replace(/\D/g, "").slice(0, 6));
                  setError(null);
                }}
                aria-label="6-digit authenticator code"
                className="h-12 w-full rounded-2xl border border-input bg-muted/40 px-4 text-center fazer-mono text-[20px] font-semibold tracking-[0.35em] text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            )}

            {view === "password" && (
              <input
                type="password"
                autoComplete="current-password"
                autoFocus
                placeholder="2FA security password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  setError(null);
                }}
                aria-label="2FA security password"
                className="h-12 w-full rounded-2xl border border-input bg-muted/40 px-4 text-[14.5px] text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            )}

            {error ? (
              <p role="alert" className="text-[13px] font-medium text-destructive text-center">
                {error}
              </p>
            ) : null}

            <button
              type="submit"
              disabled={busy || blockedByOcclusion || !canSubmit}
              className="h-11 w-full rounded-full bg-theme-btn text-white text-[14px] font-semibold tracking-tight shadow-sm hover:opacity-90 active:scale-[0.98] transition-all cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed flex items-center justify-center gap-2"
            >
              {busy ? (
                <Loader2 className="size-4 animate-spin" />
              ) : view === "passkey" ? (
                <Fingerprint className="size-4" />
              ) : view === "password" ? (
                <KeyRound className="size-4" />
              ) : (
                <ShieldCheck className="size-4" />
              )}
              <span>
                {busy
                  ? "Verifying…"
                  : view === "passkey"
                    ? passkeyAttempted
                      ? "Try Passkey again"
                      : "Verify with Passkey"
                    : view === "password"
                      ? "Verify Password"
                      : "Verify Code"}
              </span>
            </button>

            {hasMultiple ? (
              <div className="flex justify-center">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setView("choose");
                    setError(null);
                  }}
                  className="text-[13px] font-medium text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                >
                  Verify another way
                </button>
              </div>
            ) : null}
          </form>
        )}

        {view !== "loading" ? (
          <button
            type="button"
            onClick={cancelVerification}
            className="mx-5 mb-[max(18px,env(safe-area-inset-bottom))] mt-1 shrink-0 cursor-pointer py-1.5 text-center text-[14px] font-medium text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40 sm:mx-6"
          >
            Cancel
          </button>
        ) : null}
      </motion.div>
    </DrawerPortal>
  );
}

/** Global host mounted once in Providers so any outbound action can trigger 2FA step-up. */
export function MfaStepUpHost() {
  const [pending, setPending] = useState<MfaStepUpRequest | null>(null);
  const [requestSerial, setRequestSerial] = useState(0);

  useEffect(() => {
    return subscribeMfaStepUp((req) => {
      setRequestSerial((serial) => serial + 1);
      setPending((prev) => {
        prev?.resolve(null);
        return req;
      });
    });
  }, []);

  return (
    <MfaStepUpModal
      key={requestSerial}
      isOpen={pending !== null}
      actionScope={pending?.actionScope ?? "send"}
      title={pending?.title}
      passkeyOnly={pending?.passkeyOnly === true}
      onVerified={(token) => {
        const cur = pending;
        setPending(null);
        cur?.resolve(token);
      }}
      onCancel={() => {
        const cur = pending;
        setPending(null);
        cur?.resolve(null);
      }}
    />
  );
}
