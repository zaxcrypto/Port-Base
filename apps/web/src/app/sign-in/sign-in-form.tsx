"use client";

import { LoaderCircle } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { GoogleLogo } from "@/components/google-logo";
import { useSession } from "@/components/session";
import { Input } from "@/components/ui/input";
import { invalidateSharedFetch } from "@/lib/api/shared-fetch";
import { isTransientHttpStatus, withSilentRetry } from "@/lib/fetch-retry";
import { OTP_SEND_CODE_TIMEOUT_MS } from "@/lib/otp-budget";
import { safeNext } from "@/lib/session-state";
import { useTelegramWebApp } from "@/lib/telegram-context";
import { clearExplicitLogout } from "@/lib/telegram-web-app";
import { cn } from "@/lib/utils";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Seconds before the code can be sent again; keeps the resend click honest. */
const RESEND_COOLDOWN_S = 60;
const AUTH_FETCH_TIMEOUT_MS = 15_000;

function fetchAuthWithTimeout(url: string, init: RequestInit, timeoutMs = AUTH_FETCH_TIMEOUT_MS): Promise<Response> {
  return fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
}

/**
 * Starts Google sign-in through Better Auth (`POST /api/auth/sign-in/social`), which answers with the
 * Google URL to open. Google sends people back to `next`, or here with `?error=` if it didn't finish.
 * The email flow below it asks Better Auth for a 6-digit code (`/email-otp/send-verification-otp`),
 * then trades it for a session (`/sign-in/email-otp`) without leaving the page.
 *
 * TEMPORARY DUMMY (local dev, DOTS_API_MOCKS=1): the auth route answers without Google and sets a
 * `fazer_mock_session=setup` cookie, so this button lands straight in the existing /setup flow
 * (wallet -> password -> passkey). No real Google account or Circle wallet is created.
 */
export function SignInForm() {
  const params = useSearchParams();
  const next = safeNext(params.get("next"));
  const { session, refresh } = useSession();
  const { isTma, webApp, initData } = useTelegramWebApp();
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(
    params.get("error") ? "Sign-in didn't finish. Try again." : null,
  );
  // Email + code sign-in: "email" collects the address, "code" the 6 digits that were mailed to it.
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [emailBusy, setEmailBusy] = useState(false);
  // Once the code checks out this stays true until the page unmounts: the button never
  // flips back to a tappable Verify while the session resolves and the route changes.
  const [verified, setVerified] = useState(false);
  const [resendIn, setResendIn] = useState(0);

  // Already signed in: carry on to where they were going. Setup is complete only with both the
  // payment password AND the claimed Fazer ID profile - sending a half-set-up account to the
  // wallet just flashes it before RequireSession bounces them back to /setup.
  useEffect(() => {
    if (session.status === "signed-in") {
      const fullySetUp = session.security.password && session.profile !== null;
      router.replace(fullySetUp ? next : `/setup?next=${encodeURIComponent(next)}`);
    }
  }, [session, next, router]);

  // Warm the post-auth routes while the user is still typing their code, so the replace
  // after verification does not wait on the server for the setup or destination shell.
  useEffect(() => {
    router.prefetch(`/setup?next=${encodeURIComponent(next)}`);
    router.prefetch(next);
  }, [next, router]);

  // The resend countdown ticks once a second until it reaches zero.
  useEffect(() => {
    if (resendIn <= 0) return;
    const t = setTimeout(() => setResendIn(resendIn - 1), 1000);
    return () => clearTimeout(t);
  }, [resendIn]);

  /**
   * Google refuses OAuth inside Telegram's WebView (`disallowed_useragent`), so inside the Mini App
   * the button starts a handoff instead: this grabs a token and opens the sign-in in the system
   * browser, which bounces back into Telegram with it when sign-in finishes.
   */
  async function signInTma(): Promise<boolean> {
    try {
      // The handoff remembers this Telegram user (from signed init data); only they can exchange it later.
      const res = await withSilentRetry(
        () =>
          fetchAuthWithTimeout("/api/auth/tma/handoff", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ initData }),
          }),
        { isRetryableValue: (r) => isTransientHttpStatus(r.status) },
      );
      const body = (await res.json().catch(() => null)) as { token?: unknown } | null;
      if (!res.ok || typeof body?.token !== "string" || !webApp) {
        setError("Couldn't start sign-in. Try again.");
        return false;
      }
      webApp.openLink(`${window.location.origin}/api/auth/tma/google?t=${body.token}`);
      return true;
    } catch {
      setError("Couldn't reach Fazer. Check your connection and try again.");
      return false;
    }
  }

  async function signIn(provider: string = "google") {
    if (pending) return;
    clearExplicitLogout();
    setPending(true);
    setError(null);
    if (provider === "google" && isTma && webApp) {
      if (!(await signInTma())) setPending(false);
      return;
    }
    try {
      const res = await withSilentRetry(
        () =>
          fetchAuthWithTimeout("/api/auth/sign-in/social", {
            method: "POST",
            headers: { "content-type": "application/json" },
            // Google always returns to /setup first: it makes the wallet and asks for the password (and an
            // optional passkey) before anything else, and sends someone already set up straight on to `next`.
            body: JSON.stringify({ provider, callbackURL: `/setup?next=${encodeURIComponent(next)}`, errorCallbackURL: "/sign-in" }),
          }),
        { isRetryableValue: (r) => isTransientHttpStatus(r.status) },
      );
      const body = (await res.json().catch(() => null)) as { url?: unknown } | null;
      if (res.ok && typeof body?.url === "string") {
        window.location.assign(body.url);
        return;
      }
      setError(res.status === 404 ? "Sign-in isn't connected yet." : "Couldn't start sign-in. Try again.");
    } catch {
      setError("Couldn't reach Fazer. Check your connection and try again.");
    }
    setPending(false);
  }

  /** Emails the 6-digit code. Runs for "Send Code" and for "Resend code" once the cooldown ends. */
  async function sendCode() {
    const to = email.trim().toLowerCase();
    if (emailBusy || !EMAIL_RE.test(to)) return;
    clearExplicitLogout();
    setEmailBusy(true);
    setError(null);
    try {
      const res = await withSilentRetry(
        () =>
          // Send Code waits out the mailer's full retry budget (OTP_SEND_CODE_TIMEOUT_MS), so a
          // slow-but-delivered code still lands the user on code entry instead of a dead error.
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

  /** Trades the emailed code for a session, then the signed-in effect above carries on like Google. */
  async function verifyCode() {
    if (emailBusy || code.length !== 6) return;
    clearExplicitLogout();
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
        invalidateSharedFetch("/api/me");
        // The signed-in effect above navigates as soon as the session resolves; wallet
        // provisioning waits for the setup screen, so nothing blocks the transition here.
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

  const busy = pending || emailBusy;

  return (
    <div className="mt-6 flex flex-col items-center">
      <button
        type="button"
        onClick={() => void signIn("google")}
        disabled={busy}
        className={cn(
          "inline-flex h-12 w-full items-center justify-center gap-2.5 rounded-full text-[15px] font-semibold tracking-[-0.01em] transition-all duration-200 select-none",
          "bg-white text-slate-900 border border-slate-200 shadow-sm hover:bg-slate-50",
          "dark:bg-white/[0.08] dark:text-white dark:border-white/[0.14] dark:hover:bg-white/[0.12]",
          busy ? "cursor-not-allowed opacity-45" : "cursor-pointer active:scale-[0.98]",
        )}
      >
        {pending ? (
          <LoaderCircle className="size-4.5 animate-spin text-slate-900 dark:text-white" aria-hidden="true" />
        ) : (
          <GoogleLogo className="size-4.5" />
        )}
        <span>{pending ? "Opening…" : "Continue with Google"}</span>
      </button>

      {/* ------------- or ----------------- */}
      <div className="my-4 sm:my-5 flex w-full items-center gap-3.5 px-2">
        <div className="h-px flex-1 bg-border/80 dark:bg-white/[0.1]" />
        <span className="text-xs text-muted-foreground select-none">
          or
        </span>
        <div className="h-px flex-1 bg-border/80 dark:bg-white/[0.1]" />
      </div>

      <div className="flex w-full flex-col">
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
              disabled={busy || !EMAIL_RE.test(email.trim())}
              className={cn(
                "mt-0.5 inline-flex h-12 w-full items-center justify-center gap-2.5 rounded-full text-[15px] font-semibold tracking-[-0.01em] transition-all duration-200 select-none",
                "bg-theme-btn text-white shadow-sm",
                !busy && EMAIL_RE.test(email.trim())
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
            <p className="text-center text-[12px] sm:text-[13px] leading-4 text-muted-foreground">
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
              disabled={busy || code.length !== 6}
              className={cn(
                "inline-flex h-12 w-full items-center justify-center gap-2.5 rounded-full text-[15px] font-semibold tracking-[-0.01em] transition-all duration-200 select-none",
                "bg-theme-btn text-white shadow-sm",
                !busy && code.length === 6
                  ? "cursor-pointer hover:opacity-95 active:scale-[0.98]"
                  : "cursor-not-allowed opacity-45",
              )}
            >
              {emailBusy ? <LoaderCircle className="size-4.5 animate-spin text-white" aria-hidden="true" /> : null}
              <span>{verified ? "Signing in…" : emailBusy ? "Verifying…" : "Verify"}</span>
            </button>
            <div className="mt-1 flex items-center justify-center gap-3 text-[11.5px] sm:text-[12.5px] whitespace-nowrap">
              <button
                type="button"
                onClick={() => {
                  setStep("email");
                  setCode("");
                  setError(null);
                }}
                className="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline cursor-pointer"
              >
                Use a different email
              </button>
              <span className="text-muted-foreground/40" aria-hidden="true">·</span>
              <button
                type="button"
                disabled={resendIn > 0 || emailBusy}
                onClick={() => void sendCode()}
                className={cn(
                  "underline-offset-4",
                  resendIn > 0 || emailBusy ? "cursor-not-allowed text-muted-foreground/60" : "text-[#2563eb] dark:text-[#3b82f6] hover:underline cursor-pointer",
                )}
              >
                {resendIn > 0 ? `Resend in ${resendIn}s` : "Resend code"}
              </button>
            </div>
          </form>
        )}
      </div>

      {error ? (
        <p role="alert" className="mt-4 text-center text-sm text-destructive">
          {error}
        </p>
      ) : null}

    </div>
  );
}
