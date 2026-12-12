"use client";

import { Fingerprint, KeyRound, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { PinPad } from "@/components/pin-pad";
import { FazerMark3D } from "@/components/wordmark";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Approver } from "@/lib/use-approval";
import { formatCountdown } from "@/lib/verification-intent-state";

const VERIFY_WINDOW_MS = 5 * 60 * 1000;

/**
 * Canonical Fazer in-sheet verification view (`Verify Payment` header + countdown pill +
 * `Enter Your Fazer PIN` 6-dot `PinPad` + Passkey switcher + bottom `Cancel`), used inline
 * inside an active payment sheet so verification never opens a second nested popup.
 */
export function VerifyPaymentSheet({ approver }: { approver: Approver }) {
  const { ask, phase } = approver;
  const [pin, setPin] = useState("");
  const [password, setPassword] = useState("");
  const [expiresAtMs] = useState(() => Date.now() + VERIFY_WINDOW_MS);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const hasAsk = Boolean(ask);

  useEffect(() => {
    if (!hasAsk) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasAsk]);

  if (!ask) return null;

  const checking = phase === "passkey" || phase === "verifying";
  const remainingMs = Math.max(0, expiresAtMs - nowMs);

  const handleCancel = () => {
    setPin("");
    setPassword("");
    approver.cancel();
  };

  const handlePasswordSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!password || checking) return;
    approver.submit(password);
    setPassword("");
  };

  return (
    <div data-verify-view className="mx-auto flex w-full max-w-sm flex-1 flex-col px-5 pt-2 pb-[max(18px,env(safe-area-inset-bottom))]">
      <div className="flex items-center justify-between pt-0.5 shrink-0">
        <div className="flex items-center gap-2.5">
          <FazerMark3D className="w-7" />
          <h2 className="text-[18px] font-semibold tracking-tight text-foreground">Verify Payment</h2>
        </div>
        <span className="rounded-full bg-muted px-2.5 py-1 text-[12px] font-medium fazer-num text-muted-foreground">
          {formatCountdown(remainingMs)}
        </span>
      </div>

      <div className={ask.isPin ? "mt-auto w-full pt-4" : "my-auto w-full py-4"}>
        {ask.isPin ? (
          <div className="space-y-1.5">
            <h3 className="text-center text-[19px] font-semibold tracking-[-0.02em] text-foreground">
              Enter Your Fazer PIN
            </h3>
            <PinPad
              value={pin}
              onChange={setPin}
              onComplete={(completedPin) => {
                if (checking) return;
                approver.submit(completedPin);
                setPin("");
              }}
              onEscape={handleCancel}
              error={ask.message}
              busyLabel={phase === "verifying" ? "Verifying PIN..." : null}
              disabled={checking}
            />
            {ask.canUsePasskey && phase !== "verifying" ? (
              <button
                type="button"
                onClick={() => void approver.switchToPasskey()}
                disabled={checking}
                className="w-full pt-0.5 text-center text-[13px] font-medium text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40 cursor-pointer"
              >
                Use Passkey instead
              </button>
            ) : null}
          </div>
        ) : (
          <div className="space-y-3.5 py-2">
            <h3 className="text-center text-[19px] font-semibold tracking-[-0.02em] text-foreground">
              Verify Your Payment
            </h3>
            {ask.canUsePasskey ? (
              <Button
                type="button"
                size="lg"
                disabled={checking}
                onClick={() => void approver.switchToPasskey()}
                className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-full bg-theme-btn text-white text-[14px] font-semibold transition-all hover:brightness-110 active:scale-[0.98] disabled:opacity-45 cursor-pointer"
              >
                {checking ? <Loader2 className="size-4 animate-spin" /> : <Fingerprint className="size-4" />}
                <span>Verify with Passkey</span>
              </Button>
            ) : null}
            <form onSubmit={handlePasswordSubmit} className="space-y-2.5">
              <Input
                type="password"
                aria-label={ask.label}
                placeholder={ask.label}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={checking}
                className="h-11 rounded-2xl"
              />
              {ask.message ? (
                <p role="alert" className="text-center text-[12.5px] font-medium text-destructive">
                  {ask.message}
                </p>
              ) : null}
              <Button
                type="submit"
                variant={ask.canUsePasskey ? "secondary" : "default"}
                size="lg"
                disabled={checking || !password}
                className="w-full h-11 rounded-full text-[14px] font-semibold cursor-pointer"
              >
                <KeyRound className="size-4" aria-hidden="true" />
                <span>{phase === "verifying" ? "Verifying..." : "Verify Password"}</span>
              </Button>
            </form>
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={handleCancel}
        className="mt-3 w-full shrink-0 py-1.5 text-center text-[14px] font-medium text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40 cursor-pointer"
      >
        Cancel
      </button>
    </div>
  );
}
