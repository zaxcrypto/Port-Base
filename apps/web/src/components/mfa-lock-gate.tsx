"use client";

import type { PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import { ArrowLeft, ChevronRight, Fingerprint, KeyRound, Loader2, LogOut, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { PinPad } from "@/components/pin-pad";
import { Skeleton } from "@/components/ui/skeleton";
import { isPasskeyCeremonyInFlight, PasskeyError, runPasskeyAuthentication } from "@/lib/passkey";
import type { MfaGateMethods } from "@/lib/session-state";
import {
  getCachedPlatformPasskeySupport,
  initialMfaMethodView,
  probePlatformPasskeySupport,
  resolveEnrolledMfaMethods,
  type ActiveMfaMethod,
} from "@/lib/use-two-factor-status";

type GateView = "loading" | "choose" | ActiveMfaMethod | "recovery";

/**
 * Pure static skeleton of Fazer's Home layout (rail + wallet hero + quick actions + token rows +
 * right aside) rendered blurred behind the 2FA FAZER_WIZARD sheet. Zero API calls, zero PII.
 */
export function BlurredHomeSkeleton() {
  return (
    <div
      aria-hidden="true"
      data-testid="blurred-home-skeleton"
      className="pointer-events-none select-none fixed inset-0 overflow-hidden bg-white dark:bg-[#080a0f]"
    >
      <div className="fazer-fade-in-slow mx-auto flex h-dvh w-full max-w-[1380px] justify-center px-0 md:px-6 lg:px-6 xl:px-8 md:gap-6 lg:gap-8 xl:gap-12 blur-[3px] opacity-95 dark:opacity-90 scale-[1.01] transform-gpu">
        <div className="hidden md:flex w-[76px] xl:w-[252px] shrink-0 flex-col items-center xl:items-stretch gap-5 pt-7">
          <div className="flex items-center justify-center gap-2.5 px-3 xl:justify-start">
            <Skeleton className="size-8 rounded-xl bg-neutral-300/85 dark:bg-white/[0.1]" />
            <Skeleton className="hidden xl:block h-5 w-20 rounded-full bg-neutral-300/85 dark:bg-white/[0.1]" />
          </div>
          <div className="space-y-2 pt-2">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="flex items-center justify-center gap-3 px-3 py-2.5 xl:justify-start">
                <Skeleton className="size-5 rounded-full bg-neutral-300/80 dark:bg-white/[0.09]" />
                <Skeleton className={`hidden xl:block h-4 rounded-full bg-neutral-300/80 dark:bg-white/[0.09] ${i === 0 ? "w-20" : "w-24"}`} />
              </div>
            ))}
          </div>
        </div>

        <div className="min-w-0 flex-1 flex flex-col max-w-lg w-full">
          <div className="rounded-b-[40px] md:rounded-[36px] md:mt-6 bg-theme-btn/85 dark:bg-[#141720] dark:border dark:border-white/[0.08] px-6 pt-7 pb-8 shadow-sm">
            <div className="flex items-center justify-between">
              <Skeleton className="size-9 rounded-full bg-white/30 dark:bg-white/[0.1]" />
              <Skeleton className="h-5 w-24 rounded-full bg-white/30 dark:bg-white/[0.1]" />
              <Skeleton className="size-9 rounded-full bg-white/30 dark:bg-white/[0.1]" />
            </div>
            <div className="mt-8 flex flex-col items-center gap-2.5">
              <Skeleton className="h-3.5 w-24 rounded-full bg-white/30 dark:bg-white/[0.1]" />
              <Skeleton className="h-12 w-48 rounded-2xl bg-white/35 dark:bg-white/[0.12]" />
            </div>
            <div className="mt-7 mx-auto max-w-xs grid grid-cols-4 gap-4">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="flex flex-col items-center gap-2">
                  <Skeleton className="size-12 rounded-full bg-white/30 dark:bg-white/[0.1]" />
                  <Skeleton className="h-2.5 w-10 rounded-full bg-white/30 dark:bg-white/[0.08]" />
                </div>
              ))}
            </div>
          </div>

          <div className="px-4 sm:px-5 pt-5 space-y-4">
            <div className="flex items-center gap-2">
              <Skeleton className="h-9 w-24 rounded-full bg-neutral-200/90 border border-black/[0.08] dark:bg-white/[0.1] dark:border-white/[0.08]" />
              <Skeleton className="h-9 w-20 rounded-full bg-neutral-200/70 dark:bg-white/[0.07]" />
              <Skeleton className="h-9 w-24 rounded-full bg-neutral-200/70 dark:bg-white/[0.07]" />
            </div>

            <div className="space-y-2.5">
              {[0, 1, 2, 3, 4].map((i) => (
                <div
                  key={i}
                  className="flex items-center justify-between rounded-[22px] bg-white dark:bg-[#11141c] border border-black/[0.09] dark:border-white/[0.08] px-4 py-3.5"
                >
                  <div className="flex items-center gap-3">
                    <Skeleton className="size-9 rounded-full bg-neutral-300/80 dark:bg-white/[0.1]" />
                    <div className="space-y-1.5">
                      <Skeleton className="h-4 w-24 rounded-full bg-neutral-300/80 dark:bg-white/[0.1]" />
                      <Skeleton className="h-3 w-16 rounded-full bg-neutral-300/60 dark:bg-white/[0.07]" />
                    </div>
                  </div>
                  <div className="flex flex-col items-end gap-1.5">
                    <Skeleton className="h-4 w-16 rounded-full bg-neutral-300/80 dark:bg-white/[0.1]" />
                    <Skeleton className="h-3 w-12 rounded-full bg-neutral-300/60 dark:bg-white/[0.07]" />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="hidden lg:flex w-[310px] xl:w-[340px] shrink-0 flex-col gap-4 pt-[54px]">
          <div className="rounded-[24px] bg-white dark:bg-[#11141c] border border-black/[0.09] dark:border-white/[0.08] p-5 space-y-4">
            <Skeleton className="h-4 w-28 rounded-full bg-neutral-300/80 dark:bg-white/[0.1]" />
            <div className="grid grid-cols-3 gap-3">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-16 rounded-2xl bg-neutral-200/80 dark:bg-white/[0.08]" />
              ))}
            </div>
          </div>
          <div className="rounded-[24px] bg-white dark:bg-[#11141c] border border-black/[0.09] dark:border-white/[0.08] p-5 space-y-3">
            <Skeleton className="h-4 w-36 rounded-full bg-neutral-300/80 dark:bg-white/[0.1]" />
            <Skeleton className="h-24 w-full rounded-2xl bg-neutral-200/80 dark:bg-white/[0.07]" />
          </div>
        </div>
      </div>

      {/* Crisp frosted white veil in Light Mode, pure obsidian veil in Dark Mode (zero muddy grey) */}
      <div className="fixed inset-0 bg-white/20 dark:bg-[#080a0f]/40" />
    </div>
  );
}

export function MfaLockGate({
  methods,
  onUnlocked,
  onLogout,
}: {
  methods: MfaGateMethods;
  onUnlocked: () => Promise<void> | void;
  onLogout: () => Promise<void> | void;
}) {
  // If user has no passkey enrolled in DB, we don't even need to wait for WebAuthn probe!
  const needsProbe = methods.passkey && getCachedPlatformPasskeySupport() === null;
  const initialList = needsProbe
    ? null
    : resolveEnrolledMfaMethods(methods, getCachedPlatformPasskeySupport() === true);

  const [enrolled, setEnrolled] = useState<ActiveMfaMethod[] | null>(initialList);
  const [view, setView] = useState<GateView>(() => {
    const v = initialMfaMethodView(initialList);
    return v === "empty" ? "recovery" : v;
  });
  const [code, setCode] = useState("");
  const [pin, setPin] = useState("");
  const [password, setPassword] = useState("");
  const [recoveryCode, setRecoveryCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const passkeyAutoStarted = useRef(false);
  const [passkeyAttempted, setPasskeyAttempted] = useState(false);

  useEffect(() => {
    if (enrolled !== null) return;
    let active = true;
    void probePlatformPasskeySupport().then((supported) => {
      if (!active) return;
      const list = resolveEnrolledMfaMethods(methods, supported);
      setEnrolled(list);
      const v = initialMfaMethodView(list);
      setView(v === "empty" ? "recovery" : v);
    });
    return () => {
      active = false;
    };
  }, [enrolled, methods]);

  const handlePasskey = useCallback(async () => {
    if (busy || isPasskeyCeremonyInFlight()) return;
    setBusy(true);
    setError(null);
    try {
      let assertion;
      try {
        assertion = await runPasskeyAuthentication(async () => {
          const optRes = await fetch("/api/auth/2fa/verify/passkey/options", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ mode: "login" }),
          });
          const optBody = (await optRes.json().catch(() => null)) as {
            options?: PublicKeyCredentialRequestOptionsJSON;
            error?: { message?: string };
          } | null;
          if (!optRes.ok || !optBody?.options) {
            throw new PasskeyError("failed", optBody?.error?.message ?? "Could not start passkey verification.");
          }
          return optBody.options;
        }, "Preparing passkey...");
      } catch (err) {
        setError(err instanceof PasskeyError ? err.message : "Connection error. Please try again.");
        return;
      }

      const verRes = await fetch("/api/auth/2fa/verify/passkey", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "login", assertion }),
      });
      const verBody = (await verRes.json().catch(() => null)) as { error?: { message?: string } } | null;
      if (!verRes.ok) {
        setError(verBody?.error?.message ?? "Passkey verification failed.");
        return;
      }
      await onUnlocked();
    } catch {
      setError("Connection error. Please try again.");
    } finally {
      setBusy(false);
      setPasskeyAttempted(true);
    }
  }, [busy, onUnlocked]);

  // Smart default: when the gate opens straight into Passkey, fire the OS prompt immediately.
  // Cancelling the prompt keeps the gate on a "Try Passkey again" button.
  useEffect(() => {
    if (view !== "passkey" || passkeyAutoStarted.current || isPasskeyCeremonyInFlight()) return;
    passkeyAutoStarted.current = true;
    void handlePasskey();
  }, [view, handlePasskey]);

  const handlePin = useCallback(
    async (enteredPin: string) => {
      if (busy) return;
      setBusy(true);
      setError(null);
      try {
        const res = await fetch("/api/auth/2fa/verify/pin", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mode: "login", pin: enteredPin }),
        });
        const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        if (!res.ok) {
          setError(body?.error?.message ?? "Incorrect PIN. Try again.");
          setPin("");
          return;
        }
        await onUnlocked();
      } catch {
        setError("Connection error. Please try again.");
        setPin("");
      } finally {
        setBusy(false);
      }
    },
    [busy, onUnlocked],
  );

  const chooseMethod = (method: ActiveMfaMethod | "recovery") => {
    setError(null);
    setPin("");
    setView(method);
    if (method === "passkey") {
      passkeyAutoStarted.current = true;
      void handlePasskey();
    }
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (busy) return;
    if (view === "passkey") {
      await handlePasskey();
      return;
    }
    if (view !== "totp" && view !== "password" && view !== "recovery") return;

    setBusy(true);
    setError(null);
    try {
      let url = "/api/auth/2fa/verify/totp";
      let payload: Record<string, unknown> = { mode: "login", code: code.trim() };

      if (view === "password") {
        url = "/api/auth/2fa/verify/password";
        payload = { mode: "login", password };
      } else if (view === "recovery") {
        url = "/api/auth/2fa/verify/recovery";
        payload = { code: recoveryCode.trim() };
      }

      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      if (!res.ok) {
        setError(body?.error?.message ?? "Verification failed. Please try again.");
        return;
      }
      await onUnlocked();
    } catch {
      setError("Connection error. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const handleLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
      await onLogout();
    } finally {
      setLoggingOut(false);
    }
  };

  const hasMultiple = (enrolled?.length ?? 0) >= 2;
  const backTarget: GateView | null =
    view === "recovery"
      ? hasMultiple
        ? "choose"
        : enrolled?.[0] ?? null
      : view !== "choose" && view !== "loading" && hasMultiple
        ? "choose"
        : null;

  const subtitle =
    view === "choose"
      ? null
      : view === "passkey"
        ? "Use your passkey to confirm it's you."
        : view === "totp"
          ? "Enter your 6-digit authenticator code."
          : view === "pin"
            ? "Enter your 6-digit Payment PIN."
            : view === "password"
              ? "Enter your 2FA security password."
              : view === "recovery"
                ? "Enter one of your single-use recovery codes."
                : "Checking verification methods…";

  const primaryLabel =
    view === "passkey"
      ? passkeyAttempted
        ? "Try Passkey again"
        : "Verify with Passkey"
      : view === "totp"
        ? "Verify Code"
        : view === "password"
          ? "Verify Password"
          : "Use Recovery Code";

  const canSubmit =
    view === "passkey" ||
    (view === "totp" && code.replace(/\D/g, "").length === 6) ||
    (view === "password" && password.length >= 1) ||
    (view === "recovery" && recoveryCode.trim().length >= 6);

  return (
    <div data-testid="mfa-lock-gate" className="fixed inset-0 z-[200] flex flex-col justify-end items-center">
      <BlurredHomeSkeleton />

      {/* Top-right Log out pill */}
      <div className="fixed top-4 right-4 sm:top-6 sm:right-6 z-20">
        <button
          type="button"
          onClick={() => void handleLogout()}
          disabled={loggingOut}
          className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full bg-white text-neutral-900 border border-black/10 shadow-[0_2px_8px_rgba(0,0,0,0.06)] hover:bg-neutral-50 dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:hover:bg-[#1a1e27] text-[13px] font-semibold transition-all active:scale-95 cursor-pointer disabled:opacity-50"
        >
          <LogOut className="size-3.5" />
          <span>{loggingOut ? "Logging out…" : "Log out"}</span>
        </button>
      </div>

      {/* Canonical FAZER_WIZARD bottom-connected slide-up sheet,
          DrawerPortal geometry: centers 1:1 over <main> across md/lg/xl */}
      <div className="relative z-10 mx-auto flex w-full max-w-[1380px] justify-center px-0 md:px-6 lg:px-6 xl:px-8 md:gap-6 lg:gap-8 xl:gap-12">
        <div className="hidden w-[76px] xl:w-[252px] shrink-0 md:block" aria-hidden="true" />
        <div className="min-w-0 flex-1 flex justify-center">
          {/* CSS-keyframe entrance (`.fazer-sheet-enter`): wall-clock timeline driven, so the
              sheet is never stranded off-screen when rAF is throttled in a backgrounded tab. */}
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Verify your identity to continue"
            className="fazer-sheet-enter relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col max-h-[85dvh] transform-gpu"
          >
        <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />

        <div className="relative flex flex-col items-center px-6 pt-4 pb-2 text-center">
          {backTarget ? (
            <button
              type="button"
              onClick={() => {
                setView(backTarget);
                setError(null);
              }}
              disabled={busy}
              aria-label="Choose another method"
              className="absolute left-5 top-4 size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
            >
              <ArrowLeft className="size-4 stroke-[2.2]" />
            </button>
          ) : null}

          {/* eslint-disable-next-line @next/next/no-img-element -- static brand asset */}
          <img
            src="/brand/fazer-icon-3d.svg?v=2"
            alt="Fazer"
            className="size-12 rounded-[15px] mb-2.5 ring-1 ring-black/[0.04] dark:ring-white/10"
          />
          <h1 className="text-[18px] font-semibold tracking-tight text-foreground">
            Verify your identity to continue
          </h1>
          {subtitle ? (
            <p className="text-[13px] text-muted-foreground mt-0.5">{subtitle}</p>
          ) : null}
        </div>

        {view === "loading" ? (
          <div className="p-5 sm:p-6 pb-[max(24px,env(safe-area-inset-bottom))] space-y-2.5">
            <Skeleton className="h-12 w-full rounded-2xl bg-muted/80" />
            <Skeleton className="h-12 w-full rounded-2xl bg-muted/80" />
          </div>
        ) : view === "choose" ? (
          <div className="p-5 sm:p-6 pb-[max(24px,env(safe-area-inset-bottom))] space-y-3 overflow-y-auto">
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

            <div className="flex justify-center pt-1">
              <button
                type="button"
                onClick={() => chooseMethod("recovery")}
                className="text-[12.5px] font-medium text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
              >
                Use a recovery code
              </button>
            </div>
          </div>
        ) : view === "pin" ? (
          <div className="p-5 sm:p-6 pb-[max(24px,env(safe-area-inset-bottom))] space-y-3 overflow-y-auto">
            <PinPad
              value={pin}
              onChange={(val) => {
                setPin(val);
                if (val.length > 0) setError(null);
              }}
              onComplete={(entered) => void handlePin(entered)}
              error={error}
              disabled={busy}
              compact
            />
            <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 pt-1 text-[13px] font-medium text-muted-foreground">
              {backTarget === "choose" ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setView("choose");
                    setPin("");
                    setError(null);
                  }}
                  className="hover:text-foreground transition-colors cursor-pointer"
                >
                  Verify another way
                </button>
              ) : null}
              <button
                type="button"
                disabled={busy}
                onClick={() => chooseMethod("recovery")}
                className="hover:text-foreground transition-colors cursor-pointer"
              >
                Use a recovery code
              </button>
            </div>
          </div>
        ) : (
          <form
            onSubmit={(e) => void handleSubmit(e)}
            className="p-5 sm:p-6 pb-[max(24px,env(safe-area-inset-bottom))] space-y-4 overflow-y-auto"
          >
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
                className="h-12 w-full rounded-2xl border border-input bg-muted/40 px-4 text-center font-mono text-[20px] font-semibold tracking-[0.35em] text-foreground placeholder:text-muted-foreground/40 focus:outline-none focus:ring-2 focus:ring-primary/40"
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
                className="h-12 w-full rounded-2xl border border-input bg-muted/40 px-4 text-[14.5px] text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            )}

            {view === "recovery" && (
              <input
                type="text"
                autoComplete="off"
                autoFocus
                placeholder="XXXX-XXXX"
                value={recoveryCode}
                onChange={(e) => {
                  setRecoveryCode(e.target.value.toUpperCase());
                  setError(null);
                }}
                aria-label="Recovery code"
                className="h-12 w-full rounded-2xl border border-input bg-muted/40 px-4 text-center font-mono text-[16px] font-semibold tracking-[0.18em] text-foreground placeholder:text-muted-foreground/40 focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            )}

            {error ? (
              <p role="alert" className="text-[13px] font-medium text-destructive text-center">
                {error}
              </p>
            ) : null}

            <button
              type="submit"
              disabled={busy || !canSubmit}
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
              <span>{busy ? "Verifying…" : primaryLabel}</span>
            </button>

            <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 text-[13px] font-medium text-muted-foreground">
              {backTarget === "choose" ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setView("choose");
                    setError(null);
                  }}
                  className="hover:text-foreground transition-colors cursor-pointer"
                >
                  Verify another way
                </button>
              ) : backTarget ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setView(backTarget);
                    setError(null);
                  }}
                  className="hover:text-foreground transition-colors cursor-pointer"
                >
                  ← Back
                </button>
              ) : null}
              {view !== "recovery" ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => chooseMethod("recovery")}
                  className="hover:text-foreground transition-colors cursor-pointer"
                >
                  Use a recovery code
                </button>
              ) : null}
            </div>
          </form>
        )}
          </div>
        </div>
        <div className="hidden w-[310px] xl:w-[340px] shrink-0 lg:block" aria-hidden="true" />
      </div>
    </div>
  );
}
