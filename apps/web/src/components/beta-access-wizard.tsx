"use client";

import { Loader2, X } from "lucide-react";
import { motion } from "motion/react";
import { useState, type FormEvent } from "react";
import { DrawerPortal } from "@/components/drawer-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { WizardBody, WizardFooter } from "@/components/wizard-footer";
import { invalidateSharedFetch } from "@/lib/api/shared-fetch";
import { cn } from "@/lib/utils";

type VerifyFailure = { message: string; retryAfterSeconds?: number };

/**
 * The private beta invite-code wizard for mainnet. Opens from the Settings network toggle when
 * the server refuses the mainnet switch: testnet is open to everyone, so unlike the retired
 * onboarding wall this sheet is strictly contextual - closing it simply keeps the user on
 * testnet. On a valid redeem the parent retries the network-mode switch and closes the sheet.
 */
export function BetaAccessWizard({
  isOpen,
  onClose,
  onUnlocked,
}: {
  /** Cancel without redeeming: the network toggle stays on testnet. */
  onClose: () => void;
  /** Runs after a successful redeem; the parent completes the mainnet switch and closes. */
  onUnlocked: () => Promise<unknown>;
  isOpen: boolean;
}) {
  const [code, setCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const [failure, setFailure] = useState<VerifyFailure | null>(null);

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
        // The grant is server truth now: drop the cached /api/me answer before the parent
        // refreshes, or the stale betaRequired hint survives the unlock. Then hold the unlocking
        // state while the parent finishes the network-mode switch - if that never resolves
        // (network hiccup), the finally below re-arms the form so the user can retry instead of
        // staring at a dead spinner.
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

  return (
    <DrawerPortal isOpen={isOpen} onClose={onClose} zIndex="z-50">
      <motion.div
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
        onClick={(e) => e.stopPropagation()}
        data-testid="beta-access-wizard"
        className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col max-h-[88dvh] select-none transform-gpu"
      >
        {/* Top Drag Handle */}
        <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-2.5 shrink-0" />

        {/* Header */}
        <div className="grid grid-cols-3 items-center px-5 pt-2.5 pb-1">
          <div />
          <h2 className="text-center text-[15px] font-semibold tracking-tight text-foreground">
            Private Beta Access
          </h2>
          <div className="flex justify-end">
            <button
              type="button"
              aria-label="Close"
              onClick={onClose}
              className="grid size-8 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        <WizardBody className="px-5 sm:px-6">
          <form id="beta-access-form" onSubmit={handleSubmit} className="space-y-4 pt-2 pb-2">
            <p className="text-[13.5px] leading-5 text-muted-foreground text-pretty">
              Mainnet is in private beta. Enter your invite code to unlock it.
            </p>
            <div className="space-y-2">
              <label htmlFor="beta-wizard-invite-code" className="text-sm font-medium">
                Invite code
              </label>
              <Input
                id="beta-wizard-invite-code"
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
          </form>
        </WizardBody>

        <WizardFooter>
          <Button
            type="submit"
            form="beta-access-form"
            disabled={!code.trim() || busy}
            className="w-full bg-theme-btn text-white hover:opacity-90 rounded-full h-12 text-[15px] font-semibold cursor-pointer shadow-sm transition-all select-none disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {busy ? (
              <>
                <Loader2 className="size-4 animate-spin mr-1.5" aria-hidden="true" />
                {unlocking ? "Unlocking Mainnet..." : "Verifying..."}
              </>
            ) : (
              "Unlock Mainnet"
            )}
          </Button>
        </WizardFooter>
      </motion.div>
    </DrawerPortal>
  );
}
