"use client";

import { Loader2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { invalidateSharedFetch } from "@/lib/api/shared-fetch";
import { Wordmark } from "@/components/wordmark";
import { BrandPanel } from "@/app/sign-in/brand-panel";
import { cn } from "@/lib/utils";

type VerifyFailure = { message: string; retryAfterSeconds?: number };

/**
 * The private beta invite-code gate. Mounted by the session shell over every app surface while
 * the server says the signed-in user has not passed the gate; there is deliberately no skip,
 * no close, and no way forward but a valid code or signing out. The container mirrors the
 * /setup onboarding shell exactly (same card, radius, spacing and tokens) so passing the gate
 * and landing in onboarding step 1 reads as one continuous flow.
 */
export function BetaAccessGate({
  onUnlocked,
  onSignOut,
}: {
  /** Refreshes the session after a successful redeem; the gate unmounts when betaRequired clears. */
  onUnlocked: () => Promise<unknown>;
  onSignOut: () => Promise<void> | void;
}) {
  const [code, setCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const [failure, setFailure] = useState<VerifyFailure | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  const busy = submitting || unlocking;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = code.trim();
    if (!trimmed || busy) return;
    setSubmitting(true);
    setFailure(null);
    try {
      const res = await fetch("/api/beta/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: trimmed }),
      });
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: { code?: string; message?: string; retryAfterSeconds?: number };
      } | null;
      if (res.ok && body?.ok === true) {
        // Hold the unlocking state while the session refreshes: the parent shell unmounts this
        // gate only when the fresh /api/me answer clears betaRequired. If that never happens
        // (network hiccup, stale read), the finally below re-arms the form so the user can
        // retry instead of staring at a dead spinner.
        setUnlocking(true);
        invalidateSharedFetch("/api/me", { dropInflight: true });
        await onUnlocked();
        setUnlocking(false);
        return;
      }
      const retry = body?.error?.retryAfterSeconds;
      if (res.status === 429) {
        const minutes = typeof retry === "number" ? Math.max(1, Math.ceil(retry / 60)) : null;
        setFailure({
          message: minutes
            ? `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`
            : "Too many attempts. Try again later.",
          retryAfterSeconds: typeof retry === "number" ? retry : undefined,
        });
      } else if (body?.error?.code === "BETA_CODE_INVALID") {
        setFailure({ message: "That invite code is not valid. Check the code and try again." });
      } else {
        setFailure({ message: "Could not verify the code. Check your connection and try again." });
      }
    } catch {
      setFailure({ message: "Could not verify the code. Check your connection and try again." });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSignOut() {
    if (signingOut || busy) return;
    setSigningOut(true);
    try {
      await onSignOut();
    } finally {
      setSigningOut(false);
    }
  }

  return (
    <main
      data-palette="purple"
      data-testid="beta-access-gate"
      className="grid min-h-dvh p-3 max-sm:p-0 sm:p-5 lg:p-6 bg-[#e8ebf2] dark:bg-[radial-gradient(ellipse_at_50%_0%,#2a124a_0%,#150a26_55%,#0c0617_100%)]"
    >
      <div className="mx-auto grid w-full max-w-[1360px] overflow-hidden rounded-[32px] border border-border/80 bg-white shadow-[0_28px_80px_-20px_rgba(15,10,30,0.14)] max-sm:min-h-dvh max-sm:rounded-none max-sm:border-0 max-sm:shadow-none md:grid-cols-[1.02fr_1fr] lg:grid-cols-[1.05fr_1fr] lg:rounded-[40px] dark:border-white/[0.14] dark:bg-[#050308] dark:shadow-[0_32px_90px_-16px_rgba(0,0,0,0.88),0_0_0_1px_rgba(168,127,216,0.12)] max-sm:dark:shadow-none">
        <BrandPanel mobileBare />
        <section className="relative z-10 flex flex-col rounded-[32px] bg-white px-6 py-6 shadow-[-16px_0_40px_-12px_rgba(0,0,0,0.06)] max-sm:rounded-none max-sm:shadow-none max-sm:border-l-0 max-sm:pt-2 max-sm:pb-[calc(1.5rem+env(safe-area-inset-bottom))] sm:px-10 sm:py-8 lg:rounded-[40px] dark:border-l dark:border-white/[0.12] dark:bg-[linear-gradient(165deg,#19102c_0%,#120b20_55%,#0d0818_100%)] dark:shadow-[-24px_0_56px_-12px_rgba(0,0,0,0.85),inset_1px_1px_0_rgba(255,255,255,0.08)] max-sm:dark:shadow-none">
          <header className="flex items-center justify-center pt-2 max-sm:pt-4">
            <Wordmark />
          </header>
          <div className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center py-4 max-sm:justify-start max-sm:pt-10 sm:py-6">
            <form onSubmit={handleSubmit} className="space-y-5">
              <div className="space-y-2 text-center">
                <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-foreground">
                  Private Beta Access
                </h1>
                <p className="text-[14px] leading-5 text-muted-foreground text-pretty">
                  Enter your invite code to continue setting up your Fazer wallet.
                </p>
              </div>

              <div className="space-y-2">
                <label htmlFor="beta-invite-code" className="text-sm font-medium">
                  Invite code
                </label>
                <Input
                  id="beta-invite-code"
                  type="text"
                  autoComplete="off"
                  autoFocus
                  spellCheck={false}
                  disabled={busy}
                  value={code}
                  onChange={(e) => {
                    setCode(e.target.value);
                    if (failure) setFailure(null);
                  }}
                  placeholder="Paste your invite code"
                  className={cn(
                    "h-12 rounded-2xl text-[15px] transition-all",
                    failure && "border-destructive/80 focus-visible:ring-destructive",
                  )}
                />
                {failure ? (
                  <p className="text-xs text-destructive font-medium" role="alert">
                    {failure.message}
                  </p>
                ) : null}
              </div>

              <Button
                type="submit"
                disabled={!code.trim() || busy}
                className="w-full bg-theme-btn text-white hover:opacity-90 rounded-full h-12 text-[15px] font-semibold cursor-pointer shadow-sm transition-all select-none disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {busy ? (
                  <>
                    <Loader2 className="size-4 animate-spin mr-1.5" aria-hidden="true" />
                    {unlocking ? "Opening your wallet..." : "Verifying..."}
                  </>
                ) : (
                  "Continue"
                )}
              </Button>
            </form>
          </div>
          <div className="pb-2 pt-4 text-center">
            <button
              type="button"
              onClick={() => void handleSignOut()}
              disabled={signingOut || busy}
              className="text-[13px] text-muted-foreground underline-offset-4 hover:text-foreground hover:underline transition-colors disabled:opacity-50"
            >
              {signingOut ? "Signing out..." : "Sign out / use a different account"}
            </button>
          </div>
        </section>
      </div>
    </main>
  );
}
