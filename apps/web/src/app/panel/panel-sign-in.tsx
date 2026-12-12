"use client";

import { ArrowUpRight, LoaderCircle, X } from "lucide-react";
import Image from "next/image";
import { useEffect, useState } from "react";
import { GoogleLogo } from "@/components/google-logo";
import { useSession } from "@/components/session";
import { Input } from "@/components/ui/input";
import { FazerMark3D } from "@/components/wordmark";
import { invalidateSharedFetch } from "@/lib/api/shared-fetch";
import { isTransientHttpStatus, withSilentRetry } from "@/lib/fetch-retry";
import { OTP_SEND_CODE_TIMEOUT_MS } from "@/lib/otp-budget";
import { type Platform } from "@/lib/platforms";
import { useStorageAccess } from "@/lib/use-storage-access";
import { cn } from "@/lib/utils";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RESEND_COOLDOWN_S = 60;
const AUTH_FETCH_TIMEOUT_MS = 15_000;

function fetchAuthWithTimeout(url: string, init: RequestInit, timeoutMs = AUTH_FETCH_TIMEOUT_MS): Promise<Response> {
  return fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
}

/**
 * Signed out in the side panel or the in-page payment modal, matching the sign-in page's own
 * experience: Google up top (it opens in a new tab, since Google won't load inside a frame) and
 * the email code flow below it, which signs in right here because it only talks to Fazer. The
 * panel notices either finish by itself - but only while this frame may use fazer.pro's cookies.
 * Browsers that block third-party cookies keep the session out even after a fresh sign-in, so in
 * that case the first action is one tap on requestStorageAccess() (the browser's own unlock);
 * where that unlock is missing or refused, opening Fazer itself is the honest fallback.
 */
export function PanelSignIn({
  platform = "x",
  handle,
  view,
  unavailable,
  modal,
  signedInHint,
  storage: storageAccess,
  onClose,
}: {
  platform?: Platform;
  handle: string | null;
  view: "pay" | "wallet";
  unavailable: boolean;
  modal?: boolean;
  signedInHint?: boolean;
  storage?: ReturnType<typeof useStorageAccess>;
  onClose?: () => void;
}) {
  const wallet = view === "wallet";
  const { refresh } = useSession();
  const internalStorage = useStorageAccess({ enabled: !storageAccess });
  const storage = storageAccess ?? internalStorage;
  const [unlocking, setUnlocking] = useState(false);
  const [unlockMiss, setUnlockMiss] = useState(false);
  // Email + code sign-in, mirroring the sign-in page: "email" collects the address,
  // "code" the 6 digits mailed to it.
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [emailBusy, setEmailBusy] = useState(false);
  const [verified, setVerified] = useState(false);
  const [resendIn, setResendIn] = useState(0);
  const [error, setError] = useState<string | null>(null);

  // The resend countdown ticks once a second until it reaches zero.
  useEffect(() => {
    if (resendIn <= 0) return;
    const t = setTimeout(() => setResendIn(resendIn - 1), 1000);
    return () => clearTimeout(t);
  }, [resendIn]);

  /** One tap: the browser lets this frame use fazer.pro's cookies, then the session is read again. */
  async function unlock() {
    if (unlocking) return;
    setUnlockMiss(false);
    setUnlocking(true);
    const has = await storage.request();
    if (has) {
      invalidateSharedFetch("/api/me", { dropInflight: true });
      const next = await refresh();
      if (next.status !== "signed-in" && next.status !== "mfa-required" && next.status !== "2sv-required") setUnlockMiss(true);
    }
    setUnlocking(false);
  }

  /** Emails the 6-digit code, for "Continue" and for "Resend code" once the cooldown ends. */
  async function sendCode() {
    const to = email.trim().toLowerCase();
    if (emailBusy || !EMAIL_RE.test(to)) return;
    setEmailBusy(true);
    setError(null);
    try {
      const res = await withSilentRetry(
        () =>
          fetchAuthWithTimeout(
            "/api/auth/email-otp/send-verification-otp",
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ email: to, type: "sign-in" }),
            },
            OTP_SEND_CODE_TIMEOUT_MS,
          ),
        { isRetryableValue: (r) => isTransientHttpStatus(r.status) },
      );
      if (res.ok) {
        setEmail(to);
        setCode("");
        setStep("code");
        setResendIn(RESEND_COOLDOWN_S);
      } else if (res.status === 429) {
        setError("Too many requests. Wait a minute and try again.");
      } else if (res.status === 503) {
        setError("Email sign-in is temporarily busy. Try again in a moment.");
      } else {
        setError("Couldn't send the code. Try again.");
      }
    } catch {
      setError("Couldn't reach Fazer. Check your connection and try again.");
    }
    setEmailBusy(false);
  }

  /** Trades the emailed code for a session right inside this frame; the panel resolves itself. */
  async function verifyCode() {
    if (emailBusy || code.length !== 6) return;
    setEmailBusy(true);
    setError(null);
    try {
      const res = await withSilentRetry(
        () =>
          fetchAuthWithTimeout("/api/auth/sign-in/email-otp", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ email, otp: code }),
          }),
        { isRetryableValue: (r) => isTransientHttpStatus(r.status) },
      );
      if (res.ok) {
        setVerified(true);
        invalidateSharedFetch("/api/me", { dropInflight: true });
        await refresh();
        return;
      }
      const body = (await res.json().catch(() => null)) as { code?: unknown } | null;
      if (res.status === 429) setError("Too many requests. Wait a minute and try again.");
      else if (body?.code === "OTP_EXPIRED") setError("That code expired. Send a new one.");
      else if (body?.code === "TOO_MANY_ATTEMPTS") setError("Too many tries. Send a new code.");
      else setError("That code didn't work. Check it and try again.");
    } catch {
      setError("Couldn't reach Fazer. Check your connection and try again.");
    }
    setEmailBusy(false);
  }

  const signInHref = "/sign-in?next=/panel/auth-complete";
  const cookiesBlocked = storage.blocked === true;
  const showEmailFlow = !unavailable && !cookiesBlocked;

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col">
      {modal ? (
        <div className="relative flex h-12 shrink-0 items-center justify-between px-5 select-none">
          <div className="w-8 shrink-0" aria-hidden="true" />
          <div className="absolute left-1/2 flex max-w-[calc(100%-9.5rem)] -translate-x-1/2 items-center justify-center">
            {handle ? (
              <div className="inline-flex max-w-[210px] items-center gap-1.5 truncate rounded-full border border-border/70 bg-slate-100/90 px-3 py-1 text-[12px] font-medium text-foreground shadow-2xs dark:bg-slate-800/70">
                <Image src={`/brand/${platform}.svg`} alt="" width={14} height={14} className="size-3.5 shrink-0 object-contain" />
                <span className="truncate">Paying @{handle}</span>
              </div>
            ) : (
              <h2 className="truncate text-center text-[15px] font-semibold tracking-tight text-foreground">Sign in</h2>
            )}
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-muted/60 text-muted-foreground transition-all hover:bg-muted hover:text-foreground active:scale-95"
          >
            <X className="size-4 stroke-[2.2]" aria-hidden="true" />
          </button>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-8 py-6 text-center">
        <FazerMark3D className="w-14" />
        <h1 className="mt-4 max-w-full truncate text-[19px] font-semibold tracking-[-0.02em]">
          {signedInHint && cookiesBlocked ? "Unlock your Fazer session" : "Sign in to Fazer"}
        </h1>
        <p className="mt-1.5 max-w-[18rem] text-[13.5px] text-pretty text-muted-foreground">
          {unavailable
            ? "Fazer can't reach your account right now. This panel tries again by itself."
            : signedInHint && cookiesBlocked
              ? "Signed in on fazer.pro. One tap connects it here."
              : cookiesBlocked
                ? "Signed in on fazer.pro already? One tap uses it here."
                : wallet
                  ? "Google opens in a new tab; email signs in right here."
                  : "Sign in once to pay."}
        </p>

        <div className="mt-6 w-full max-w-[300px] space-y-3">
          {cookiesBlocked && !unavailable ? (
            <button
              type="button"
              onClick={() => void unlock()}
              disabled={unlocking}
              className={cn(
                "inline-flex h-12 w-full items-center justify-center gap-2.5 rounded-full bg-theme-btn text-[15px] font-semibold tracking-[-0.01em] text-white shadow-sm transition-all duration-200 select-none",
                unlocking ? "cursor-not-allowed opacity-45" : "cursor-pointer hover:opacity-95 active:scale-[0.98]",
              )}
            >
              {unlocking ? <LoaderCircle className="size-4.5 animate-spin text-white" aria-hidden="true" /> : null}
              <span>{unlocking ? "Unlocking…" : "Use your Fazer sign-in"}</span>
            </button>
          ) : null}

          {storage.denied && cookiesBlocked ? (
            <p className="text-[12.5px] text-pretty text-muted-foreground">Your browser blocked session access here. Open Fazer in a tab or use the toolbar popup.</p>
          ) : null}

          {unlockMiss && !cookiesBlocked ? (
            <p className="text-[12.5px] text-pretty text-muted-foreground">No sign-in found in this browser. Sign in once below.</p>
          ) : null}

          {!unavailable ? (
            <a
              href={signInHref}
              target="_blank"
              rel="noopener"
              className={cn(
                "inline-flex h-12 w-full items-center justify-center gap-2.5 rounded-full text-[15px] font-semibold tracking-[-0.01em] transition-all duration-200 select-none",
                "border border-slate-200 bg-white text-slate-900 shadow-sm hover:bg-slate-50",
                "dark:border-white/[0.14] dark:bg-white/[0.08] dark:text-white dark:hover:bg-white/[0.12]",
                "cursor-pointer active:scale-[0.98]",
              )}
            >
              <GoogleLogo className="size-4.5" />
              <span>Continue with Google</span>
              <ArrowUpRight className="size-4 opacity-50" aria-hidden="true" />
            </a>
          ) : null}

          {showEmailFlow ? (
            <>
              <div className="flex w-full items-center gap-3.5 px-2 py-1">
                <div className="h-px flex-1 bg-border/80 dark:bg-white/[0.1]" />
                <span className="text-xs text-muted-foreground select-none">or</span>
                <div className="h-px flex-1 bg-border/80 dark:bg-white/[0.1]" />
              </div>

              {step === "email" ? (
                <form
                  className="flex w-full flex-col gap-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void sendCode();
                  }}
                >
                  <Input
                    type="email"
                    inputMode="email"
                    autoComplete="email"
                    placeholder="you@example.com"
                    aria-label="Email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="h-12 rounded-full px-5 text-left border-slate-200 dark:border-white/[0.14] dark:bg-white/[0.06]"
                  />
                  <button
                    type="submit"
                    disabled={emailBusy || !EMAIL_RE.test(email.trim())}
                    className={cn(
                      "inline-flex h-12 w-full items-center justify-center gap-2.5 rounded-full text-[15px] font-semibold tracking-[-0.01em] transition-all duration-200 select-none",
                      "bg-theme-btn text-white shadow-sm",
                      !emailBusy && EMAIL_RE.test(email.trim())
                        ? "cursor-pointer hover:opacity-95 active:scale-[0.98]"
                        : "cursor-not-allowed opacity-45",
                    )}
                  >
                    {emailBusy ? <LoaderCircle className="size-4.5 animate-spin text-white" aria-hidden="true" /> : null}
                    <span>{emailBusy ? "Sending…" : "Continue"}</span>
                  </button>
                </form>
              ) : (
                <form
                  className="flex w-full flex-col items-center gap-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void verifyCode();
                  }}
                >
                  <p className="text-center text-[13px] leading-5 text-muted-foreground">
                    We sent a 6-digit code to <span className="font-medium text-foreground">{email}</span>
                  </p>
                  <Input
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    placeholder="000000"
                    aria-label="6-digit code"
                    maxLength={6}
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                    className="h-12 rounded-full text-center text-xl font-semibold tracking-[0.45em] placeholder:tracking-[0.45em] placeholder:text-muted-foreground/40"
                  />
                  <button
                    type="submit"
                    disabled={emailBusy || code.length !== 6}
                    className={cn(
                      "inline-flex h-12 w-full items-center justify-center gap-2.5 rounded-full text-[15px] font-semibold tracking-[-0.01em] transition-all duration-200 select-none",
                      "bg-theme-btn text-white shadow-sm",
                      !emailBusy && code.length === 6
                        ? "cursor-pointer hover:opacity-95 active:scale-[0.98]"
                        : "cursor-not-allowed opacity-45",
                    )}
                  >
                    {emailBusy ? <LoaderCircle className="size-4.5 animate-spin text-white" aria-hidden="true" /> : null}
                    <span>{verified ? "Signing in…" : emailBusy ? "Verifying…" : "Verify"}</span>
                  </button>
                  <div className="mt-1 flex items-center gap-4 text-[12.5px]">
                    <button
                      type="button"
                      onClick={() => {
                        setStep("email");
                        setCode("");
                        setError(null);
                      }}
                      className="text-muted-foreground underline underline-offset-4 hover:text-foreground"
                    >
                      Use a different email
                    </button>
                    <button
                      type="button"
                      disabled={resendIn > 0 || emailBusy}
                      onClick={() => void sendCode()}
                      className={cn(
                        "underline underline-offset-4",
                        resendIn > 0 || emailBusy ? "cursor-not-allowed text-muted-foreground/60 no-underline" : "text-[#2563eb] hover:text-[#3b82f6]",
                      )}
                    >
                      {resendIn > 0 ? `Resend in ${resendIn}s` : "Resend code"}
                    </button>
                  </div>
                </form>
              )}
            </>
          ) : null}

          {error ? (
            <p role="alert" className="text-center text-[13px] text-destructive">
              {error}
            </p>
          ) : null}

          {view === "pay" && handle ? (
            <a
              href={`/send?platform=${platform}&to=${encodeURIComponent(handle)}`}
              target="_blank"
              rel="noopener"
              className="block text-center text-[13px] font-medium text-muted-foreground underline underline-offset-4 transition-colors hover:text-foreground"
            >
              Or open payment on Fazer
            </a>
          ) : null}

          <p className="text-center text-xs text-pretty text-muted-foreground">
            By signing in you agree to the{" "}
            <a href="/terms" target="_blank" rel="noopener" className="font-medium text-foreground underline underline-offset-4">
              terms of use
            </a>{" "}
            and{" "}
            <a href="/privacy" target="_blank" rel="noopener" className="font-medium text-foreground underline underline-offset-4">
              privacy policy
            </a>
          </p>
        </div>
      </div>
    </div>
  );
}
