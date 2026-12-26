"use client";

import { Fingerprint, KeyRound, RotateCw } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useId, useState } from "react";
import { DrawerPortal } from "@/components/drawer-shell";
import { PinPad } from "@/components/pin-pad";
import { FazerMark3D } from "@/components/wordmark";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Approver, PasswordAsk } from "@/lib/use-approval";
import type { StepUpRequest } from "@/lib/api/contract";
import { cn } from "@/lib/utils";

function shortRecipient(value: string): string {
  const trimmed = value.trim();
  if (/^0x[0-9a-fA-F]{40}$/.test(trimmed)) {
    return `${trimmed.slice(0, 6)}...${trimmed.slice(-4)}`;
  }
  if (trimmed.length > 26) return `${trimmed.slice(0, 12)}...${trimmed.slice(-6)}`;
  return trimmed;
}

export function formatApprovalSummary(action: StepUpRequest | null | undefined): string | null {
  if (!action) return null;
  if (action.type === "payment") {
    const token = action.token?.trim() || "USDC";
    const handle = action.handle.replace(/^@/, "");
    return `${action.amount} ${token} to @${handle}`;
  }
  if (action.type === "transfer") {
    const token = action.token?.trim() || "USDC";
    return `${action.amount} ${token} to ${shortRecipient(action.recipient)}`;
  }
  return null;
}

/**
 * The passkey approval sheet: same bottom-anchored sliding shell as the PIN sheet, centered.
 * Mounted for the whole approval lifecycle - "preparing" while methods load, "passkey" while the
 * OS prompt is up, "verifying" right after the assertion - with an optional PIN/password fallback.
 */
export function PasskeyApprovalSheet({ approver }: { approver: Approver }) {
  const { phase } = approver;
  const open = !approver.ask && (phase === "preparing" || phase === "passkey" || phase === "verifying");
  const summary = formatApprovalSummary(approver.activeAction);
  const status =
    phase === "preparing"
      ? "Getting things ready..."
      : phase === "verifying"
        ? "Verifying passkey..."
        : "Waiting for your passkey...";
  return (
    <DrawerPortal isOpen={open} onClose={approver.cancel} zIndex="z-[200]">
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label="Confirm with Passkey"
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
        className="relative z-10 flex max-h-[100dvh] w-full max-w-lg flex-col overflow-y-auto rounded-t-[28px] border-t border-border bg-card px-6 pb-[max(20px,env(safe-area-inset-bottom))] shadow-[0_-12px_48px_rgba(0,0,0,0.18)] dark:border-white/[0.1]"
      >
        <div className="mx-auto mt-3 h-1.5 w-11 shrink-0 rounded-full bg-muted-foreground/25" aria-hidden="true" />
        <div className="flex items-center justify-center gap-2.5 pt-4 text-center">
          <FazerMark3D className="w-7" />
          <h2 className="text-[18px] font-semibold tracking-[-0.02em] text-foreground">
            Confirm with Passkey
          </h2>
        </div>
        {summary ? (
          <p className="mt-2 text-center text-[13px] font-medium text-muted-foreground fazer-num truncate">
            {summary}
          </p>
        ) : null}

        <div className="flex flex-col items-center pt-6 text-center">
          <span className="grid size-16 place-items-center rounded-full bg-muted/70 text-muted-foreground">
            <Fingerprint className="size-7 animate-pulse motion-reduce:animate-none" aria-hidden="true" />
          </span>
          <p aria-live="polite" className="mt-4 flex items-center gap-2 text-[14px] font-medium text-foreground">
            {phase === "verifying" ? <RotateCw className="size-3.5 animate-spin text-muted-foreground" aria-hidden="true" /> : null}
            {status}
          </p>
        </div>

        {approver.canUsePassword && phase === "passkey" ? (
          <button
            type="button"
            onClick={approver.usePasswordInstead}
            className="mx-auto mt-4 flex cursor-pointer items-center gap-2 text-[13px] font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            <KeyRound className="size-4" aria-hidden="true" />
            {approver.isPin ? "Use PIN instead" : "Use password instead"}
          </button>
        ) : null}

        <button
          type="button"
          onClick={approver.cancel}
          className="mt-3 w-full shrink-0 cursor-pointer py-1.5 text-center text-[14px] font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          Cancel
        </button>
      </motion.div>
    </DrawerPortal>
  );
}

/**
 * Approval prompt:
 * - A Payment PIN ask never renders inline: it opens as Fazer's canonical bottom-anchored sliding
 *   sheet titled "Enter Your Fazer PIN", so the keypad is never clipped by or appended to the form.
 * - The passkey step opens the same kind of sheet ("Confirm with Passkey"), centered, through
 *   PasskeyApprovalSheet - mounted here so every ApprovalPrompt consumer gets it.
 * - A legacy password ask renders inline as before: compact with "Approve with passkey" /
 *   "Approve with password" / "Cancel" when both are available, expanding the password input on tap.
 */
export function ApprovalPrompt({ approver, className }: { approver: Approver; className?: string }) {
  const { ask, phase } = approver;
  const [password, setPassword] = useState("");
  const [passwordExpanded, setPasswordExpanded] = useState(false);
  const id = useId();
  const [pinAskSnapshot, setPinAskSnapshot] = useState<PasswordAsk | null>(ask?.isPin ? ask : null);
  const [previousPinAsk, setPreviousPinAsk] = useState<PasswordAsk | null>(ask?.isPin ? ask : null);
  if (ask?.isPin && ask !== previousPinAsk) {
    setPreviousPinAsk(ask);
    setPinAskSnapshot(ask);
  }
  const checking = phase === "passkey" || phase === "verifying";
  const verifying = phase === "verifying";
  const showPasswordForm = ask ? !ask.canUsePasskey || passwordExpanded || Boolean(ask.message) : false;

  function approve() {
    if (!password || checking) return;
    approver.submit(password);
    setPassword("");
  }

  function cancelAsk() {
    setPasswordExpanded(false);
    setPassword("");
    approver.cancel();
  }

  const pinAsk = ask?.isPin ? ask : null;
  const sheetAsk = pinAsk ?? pinAskSnapshot;
  const pinSheet = sheetAsk ? (
    <DrawerPortal isOpen={Boolean(pinAsk)} onClose={cancelAsk} zIndex="z-[200]">
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label="Enter Your Fazer PIN"
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
        className="relative z-10 flex max-h-[100dvh] w-full max-w-lg flex-col overflow-y-auto rounded-t-[28px] border-t border-border bg-card px-6 pb-[max(20px,env(safe-area-inset-bottom))] shadow-[0_-12px_48px_rgba(0,0,0,0.18)] dark:border-white/[0.1]"
      >
        <div className="mx-auto mt-3 h-1.5 w-11 shrink-0 rounded-full bg-muted-foreground/25" aria-hidden="true" />
        <div className="flex items-center justify-center gap-2.5 pt-4 text-center">
          <FazerMark3D className="w-7" />
          <h2 className="text-[18px] font-semibold tracking-[-0.02em] text-foreground">
            Enter Your Fazer PIN
          </h2>
        </div>
        {formatApprovalSummary(approver.activeAction) ? (
          <p className="mt-2 text-center text-[13px] font-medium text-muted-foreground fazer-num truncate">
            {formatApprovalSummary(approver.activeAction)}
          </p>
        ) : null}

        <div className="mt-4">
          <PinPad
            value={password}
            onChange={setPassword}
            onComplete={(pin) => {
              if (checking || !pinAsk) return;
              approver.submit(pin);
              setPassword("");
            }}
            onEscape={cancelAsk}
            error={sheetAsk.message}
            busyLabel={verifying ? "Verifying PIN..." : null}
            disabled={checking || !pinAsk}
          />
        </div>

        {sheetAsk.canUsePasskey && !verifying ? (
          <button
            type="button"
            onClick={approver.switchToPasskey}
            disabled={checking || !pinAsk}
            className="mx-auto mt-1 flex cursor-pointer items-center gap-2 text-[13px] font-medium text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
          >
            <Fingerprint className="size-4" aria-hidden="true" />
            Use Passkey instead
          </button>
        ) : null}

        <button
          type="button"
          disabled={!pinAsk}
          onClick={cancelAsk}
          className="mt-3 w-full shrink-0 cursor-pointer py-1.5 text-center text-[14px] font-medium text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
        >
          Cancel
        </button>
      </motion.div>
    </DrawerPortal>
  ) : null;

  const passkeySheet = <PasskeyApprovalSheet approver={approver} />;
  if (!ask) return <>{pinSheet}{passkeySheet}</>;
  if (ask.isPin) return <>{pinSheet}{passkeySheet}</>;


  return (
    <div role="group" aria-label="Approve this action" className={cn("space-y-2.5", className)}>
      {passkeySheet}
      {ask.canUsePasskey ? (
        <Button
          type="button"
          size="lg"
          className="w-full rounded-full h-11 text-[15px] font-semibold tracking-[-0.01em] bg-theme-btn text-white hover:opacity-95 shadow-none active:scale-[0.98] transition-all cursor-pointer"
          onClick={approver.switchToPasskey}
          disabled={checking}
        >
          <Fingerprint className="size-4" aria-hidden="true" />
          {checking ? "Waiting for your passkey…" : "Approve with passkey"}
        </Button>
      ) : null}

      {ask.canUsePasskey && !showPasswordForm ? (
        <Button
          type="button"
          variant="secondary"
          size="lg"
          className="w-full rounded-full h-11 text-[15px] font-semibold tracking-[-0.01em] border border-border/80 cursor-pointer"
          onClick={() => setPasswordExpanded(true)}
          disabled={checking}
        >
          <KeyRound className="size-4" aria-hidden="true" />
          Approve with password
        </Button>
      ) : null}

      <AnimatePresence initial={false}>
        {showPasswordForm ? (
          <motion.div
            key="password-expand"
            initial={ask.canUsePasskey ? { height: 0, opacity: 0 } : false}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            className="overflow-hidden"
          >
            <div className="space-y-2.5 px-1 -mx-1 py-1">
              <label htmlFor={`${id}-password`} className="sr-only">
                {ask.label}
              </label>
              <Input
                id={`${id}-password`}
                type="password"
                autoComplete="current-password"
                placeholder="Enter your password"
                autoFocus
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter") return;
                  e.preventDefault();
                  approve();
                }}
                aria-invalid={ask.message ? true : undefined}
                aria-describedby={ask.message ? `${id}-message` : undefined}
                disabled={checking}
                className="h-11 rounded-xl text-[15px]"
              />

              {ask.message ? (
                <p id={`${id}-message`} role="alert" className="text-sm text-pretty text-destructive">
                  {ask.message}
                </p>
              ) : null}

              <Button
                type="button"
                size="lg"
                className={cn(
                  "w-full rounded-full h-11 text-[15px] font-semibold tracking-[-0.01em] shadow-none active:scale-[0.98] transition-all cursor-pointer",
                  ask.canUsePasskey
                    ? "bg-secondary text-foreground border border-border/80 hover:bg-muted"
                    : "bg-theme-btn text-white hover:opacity-95",
                )}
                onClick={approve}
                disabled={!password || checking}
              >
                Approve with password
              </Button>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      <Button
        type="button"
        variant="ghost"
        size="default"
        className="w-full rounded-full text-sm font-medium text-muted-foreground hover:text-foreground cursor-pointer"
        onClick={cancelAsk}
      >
        Cancel
      </Button>
    </div>
  );
}
