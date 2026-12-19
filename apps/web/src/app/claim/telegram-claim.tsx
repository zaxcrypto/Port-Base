"use client";

import { AlertCircle, Check, ChevronDown, Copy, ExternalLink, RotateCw, Wallet } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useState } from "react";
import { AssetTokenIcon } from "@/components/asset-token-icon";
import { FazerReceiptCard } from "@/components/fazer-receipt";
import { openFazerProfile, SenderProfilePill } from "@/components/sender-profile-pill";
import { UserProfileDrawer, type FazerUserProfileData } from "@/components/user-profile-drawer";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { checkDestination, shortAddress } from "@/lib/address";
import { claimFeeDisplay } from "@/lib/fee-display";
import { FAZER_MAINNET_CLAIM_FEE_BPS } from "@/lib/fees";
import { showUsdc } from "@/lib/amount";
import type { NetworkMode } from "@/lib/network-mode";
import { networkModeHeaders } from "@/lib/network-mode-client";
import { formatDay } from "@/lib/payment-labels";
import { useTelegramWebApp } from "@/lib/telegram-context";
import { cn } from "@/lib/utils";

/**
 * The Mini App claim flow for Telegram escrows, reached from the bot DM's web_app button. Every call
 * is authenticated by signed `initData`, the server verifies it and refuses anyone but the recipient,
 * so this component never handles OAuth or claim-session cookies. Claim passwords are entered here,
 * over HTTPS with a masked input, never in a Telegram chat.
 */

type Preview = {
  ok: true;
  payment: {
    id: string;
    networkMode?: NetworkMode;
    status: string;
    amount: string;
    fee: string;
    receive: string;
    senderHandle: string;
    senderDisplayName: string;
    senderAvatarUrl: string | null;
    recipientHandle: string;
    requiresPassword: boolean;
    isPrivate: boolean;
    claimCode: string | null;
    claimedTo?: string | null;
    txHash?: string | null;
    explorerUrl?: string | null;
    token?: string;
    expiresAt: string | null;
    expiryHours: number | null;
    expiresInHours: number | null;
  };
  canClaimToFazer: boolean;
  signedIn: boolean;
};

type LoadState =
  | { kind: "loading" }
  | { kind: "failed"; code: string; message: string }
  | { kind: "ready"; preview: Preview };

type Step = "password" | "destination" | "external" | "confirm" | "done";

type PollOutcome =
  | { kind: "pending" }
  | { kind: "settled" }
  | { kind: "failed"; errorMessage: string }
  | { kind: "timed_out" };

async function post<T>(path: string, body: unknown, mode?: NetworkMode): Promise<{ res: Response; json: T | null }> {
  const res = await fetch(path, {
    method: "POST",
    headers: networkModeHeaders({ "content-type": "application/json" }, mode),
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => null)) as T | null;
  return { res, json };
}

const errMessage = (json: { error?: { message?: string } } | null, fallback: string) =>
  json?.error?.message ?? fallback;

export function TelegramClaim({ token }: { token: string }) {
  const { webApp, initData } = useTelegramWebApp();
  const [load, setLoad] = useState<LoadState>({ kind: "loading" });
  const [step, setStep] = useState<Step>("password");
  const [password, setPassword] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [address, setAddress] = useState("");
  const [addressError, setAddressError] = useState("");
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [needsFazerAccount, setNeedsFazerAccount] = useState(false);
  const [claimedTo, setClaimedTo] = useState<string | null>(null);
  const [settlement, setSettlement] = useState<{ settled: boolean; txHash: string | null; explorerUrl: string | null }>({ settled: false, txHash: null, explorerUrl: null });
  const [pollOutcome, setPollOutcome] = useState<PollOutcome>({ kind: "pending" });
  const [pollNonce, setPollNonce] = useState(0);
  const [profileUser, setProfileUser] = useState<FazerUserProfileData | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [addressCopied, setAddressCopied] = useState(false);

  const preview = load.kind === "ready" ? load.preview : null;
  const payment = preview?.payment ?? null;
  const symbol = (payment?.token ?? "USDC").toUpperCase();

  const loadPreview = useCallback(async () => {
    if (!initData) return;
    setLoad({ kind: "loading" });
    const { res, json } = await post<Preview & { error?: { code?: string; message?: string } }>(
      "/api/claim/telegram/preview",
      { token, initData },
    );
    if (!res.ok || !json?.ok) {
      setLoad({
        kind: "failed",
        code: json?.error?.code ?? "INTERNAL",
        message: json?.error?.message ?? "Couldn't open this claim. Try again in a moment.",
      });
      return;
    }
    setLoad({ kind: "ready", preview: json });
    if (json.payment.status === "claimed") {
      // Already claimed: hydrate the settled receipt straight from the preview so the user sees
      // the real tx link instead of an error or a spinner.
      setClaimedTo(json.payment.claimedTo ?? null);
      setSettlement({ settled: true, txHash: json.payment.txHash ?? null, explorerUrl: json.payment.explorerUrl ?? null });
      setPollOutcome({ kind: "settled" });
      setStep("done");
      return;
    }
    setStep(json.payment.requiresPassword ? "password" : "destination");
  }, [initData, token]);

  useEffect(() => {
    const t = setTimeout(() => void loadPreview(), 0);
    return () => clearTimeout(t);
  }, [loadPreview]);

  // Once queued, follow the payment until the escrow marks it claimed with txHash. Signed initData
  // authenticates the poll (the Mini App has no session cookie), a failureReason or HTTP error stops
  // the spinner, and forty quiet polls means the settlement timed out.
  useEffect(() => {
    // Nothing to poll once settlement already landed or the payment is claimed: the receipt is
    // final, and another status call could only resurrect a spinner under it.
    if (step !== "done" || !payment?.id || settlement.settled || payment.status === "claimed") return;
    let cancelled = false;
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const fail = (message: string) => {
      setPollOutcome({ kind: "failed", errorMessage: message });
    };

    const poll = async () => {
      if (cancelled || attempts >= 40) {
        if (!cancelled) setPollOutcome({ kind: "timed_out" });
        return;
      }
      attempts += 1;
      try {
        const res = await fetch(`/api/claim/status/${encodeURIComponent(payment.id)}`, {
          cache: "no-store",
          headers: initData ? { "x-telegram-init-data": initData } : undefined,
        });
        const json = (await res.json().catch(() => null)) as {
          status?: string;
          settled?: boolean;
          txHash?: string | null;
          explorerUrl?: string | null;
          failureReason?: string | null;
          error?: { message?: string };
        } | null;
        if (cancelled) return;
        if (res.ok && json) {
          if (json.status === "claimed") {
            setSettlement({ settled: true, txHash: json.txHash ?? null, explorerUrl: json.explorerUrl ?? null });
            setPollOutcome({ kind: "settled" });
            return;
          }
          if (!json.settled && json.status === "held" && json.failureReason) {
            fail(json.failureReason);
            return;
          }
          if (json.settled || json.txHash) {
            setSettlement({ settled: Boolean(json.settled), txHash: json.txHash ?? null, explorerUrl: json.explorerUrl ?? null });
            if (json.settled && (json.txHash || json.explorerUrl)) {
              setPollOutcome({ kind: "settled" });
              return;
            }
          }
        } else if (res.status === 401 || res.status === 403) {
          fail(json?.error?.message ?? "This Telegram account can't view this claim status.");
          return;
        } else if (res.status >= 500) {
          fail(json?.error?.message ?? "Fazer couldn't check the claim status. Try again.");
          return;
        }
      } catch {
        // Keep polling quietly on transient network errors
      }
      if (!cancelled && attempts < 40) {
        timer = setTimeout(() => void poll(), 2_000);
      } else if (!cancelled) {
        setPollOutcome({ kind: "timed_out" });
      }
    };

    timer = setTimeout(() => void poll(), 800);
    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, [step, payment?.id, payment?.status, settlement.settled, initData, pollNonce]);

  const verifyPassword = async () => {
    if (!payment || !password || busy) return;
    setBusy(true);
    setPasswordError("");
    try {
      const { res, json } = await post<{ ok?: boolean; error?: { code?: string; message?: string } }>(
        "/api/claim/telegram/verify-password",
        { token, initData, password },
      );
      if (!res.ok || !json?.ok) {
        setPasswordError(errMessage(json, "Incorrect claim password. Try again."));
        return;
      }
      setStep("destination");
    } catch {
      setPasswordError("Couldn't verify right now. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const claim = async (destination?: string) => {
    if (!payment || busy) return;
    setBusy(true);
    setSubmitError("");
    setNeedsFazerAccount(false);
    try {
      const { res, json } = await post<{ paymentId?: string; to?: string; error?: { code?: string; message?: string } }>(
        "/api/claim/telegram",
        { token, initData, ...(payment.requiresPassword ? { password } : {}), ...(destination ? { destination } : {}) },
        payment.networkMode,
      );
      if (res.status === 409 && (json?.error?.code === "ALREADY_CLAIMED" || json?.error?.code === "NOT_CLAIMABLE")) {
        // Claimed between preview and submit: reload and show the settled receipt, not an error.
        await loadPreview();
        return;
      }
      if (json?.error?.code === "FAZER_ACCOUNT_REQUIRED") {
        setNeedsFazerAccount(true);
        return;
      }
      if (!res.ok || !json?.paymentId) {
        setSubmitError(errMessage(json, "Couldn't claim this payment. Try again."));
        return;
      }
      setClaimedTo(json.to ?? null);
      // A fresh claim starts a clean poll: stale settled/failed state from an earlier attempt
      // can never leak into the new round.
      setPollOutcome({ kind: "pending" });
      setSettlement({ settled: false, txHash: null, explorerUrl: null });
      setStep("done");
    } catch {
      setSubmitError("Couldn't reach Fazer. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  /** Google sign-in refuses Telegram's WebView, so it runs in the system browser via a handoff token. */
  const signIn = async () => {
    if (!webApp) return;
    setBusy(true);
    try {
      const { res, json } = await post<{ token?: string }>("/api/auth/tma/handoff", { initData });
      if (!res.ok || typeof json?.token !== "string") {
        setSubmitError("Couldn't start sign-in. Try again.");
        return;
      }
      webApp.openLink(`${window.location.origin}/api/auth/tma/google?t=${json.token}`);
    } catch {
      setSubmitError("Couldn't reach Fazer. Try again.");
    } finally {
      setBusy(false);
    }
  };

  /** Opens Fazer Settings so a signed-in user can link this Telegram account to their wallet. */
  const openFazerSettings = () => {
    const url = `${window.location.origin}/settings`;
    if (webApp) webApp.openLink(url);
    else window.open(url, "_blank", "noopener");
  };

  /** Back to the destination step so a failed claim can be submitted again cleanly. */
  const retryClaim = () => {
    setPollOutcome({ kind: "pending" });
    setSettlement({ settled: false, txHash: null, explorerUrl: null });
    setSubmitError("");
    setStep("destination");
  };

  /** Re-runs the status poll without leaving the done screen. */
  const checkStatus = () => {
    setPollOutcome({ kind: "pending" });
    setPollNonce((n) => n + 1);
  };

  const submitExternal = () => {
    const checked = checkDestination(address);
    if (!checked.ok) {
      setAddressError(checked.error);
      return;
    }
    setAddressError("");
    setAddress(checked.address);
    setStep("confirm");
  };

  // The failure banner and the receipt can never share the screen: a settled or claiming poll
  // paints the receipt, and only its absence lets a failed or timed-out outcome show instead.
  const showReceipt = Boolean(
    payment && (payment.status === "claimed" || settlement.settled || (step === "done" && pollOutcome.kind !== "failed" && pollOutcome.kind !== "timed_out")),
  );
  const showPollFailure = !showReceipt && step === "done" && (pollOutcome.kind === "failed" || pollOutcome.kind === "timed_out");

  /* ---------- screens ---------- */

  if (load.kind === "loading") {
    return (
      <div className="surface rounded-[26px] p-6 space-y-4">
        <Skeleton className="h-8 w-40 rounded-full bg-muted" />
        <Skeleton className="h-24 w-full rounded-[20px] bg-muted" />
        <Skeleton className="h-11 w-full rounded-full bg-muted" />
      </div>
    );
  }

  if (load.kind === "failed") {
    const wrongAccount = load.code === "WRONG_TELEGRAM_ACCOUNT";
    const expired = load.code === "INIT_DATA_INVALID";
    return (
      <div className="surface rounded-[26px] p-6 sm:p-7 text-center space-y-4">
        <div className="space-y-1.5">
          <p className="text-[20px] font-bold tracking-tight text-foreground">
            {wrongAccount ? "This payment is for another Telegram user" : expired ? "This link expired" : "Couldn't open this claim"}
          </p>
          <p className="mx-auto max-w-[38ch] text-[14px] text-pretty text-muted-foreground">
            {wrongAccount
              ? "The link was forwarded, but the funds are locked to a different Telegram account."
              : expired
                ? "Reopen it from the Telegram message. Telegram links stay fresh for about an hour at a time."
                : load.message}
          </p>
        </div>
        {!wrongAccount && (
          <Button variant="secondary" size="lg" className="w-full rounded-full" onClick={() => void loadPreview()}>
            <RotateCw aria-hidden="true" />
            Try again
          </Button>
        )}
      </div>
    );
  }

  if (!payment) return null;

  return (
    <div className="space-y-4">
      {/* Payment summary, mirroring the send "Review Payment" card: centred USDC amount
          hero, then hairline-separated single-line detail rows. */}
      <div className="surface rounded-[22px] border border-border/80 px-4 sm:px-5 py-3.5 shadow-xs">
        <div className="text-center border-b border-border/50 pb-3 pt-0.5">
          <span className="text-[12px] text-muted-foreground font-medium block">You are receiving</span>
          <div className="mt-1 flex items-center justify-center gap-1.5">
            <AssetTokenIcon symbol={symbol} size={28} className="size-7 select-none" />
            <span className="text-3xl font-light text-foreground tracking-tight fazer-num">
              {showUsdc(payment.receive)}
            </span>
            <span className="text-xl font-normal text-muted-foreground">{symbol}</span>
          </div>
        </div>
        {/* Detail rows collapse behind an expander so the action card below stays in view. */}
        <AnimatePresence initial={false}>
          {detailsOpen && (
            <motion.dl
              key="claim-details"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
              className="overflow-hidden text-[13px]"
            >
              <div className="flex items-center justify-between gap-3 py-2.5 border-b border-border/50">
                <dt className="text-muted-foreground shrink-0">Sender :</dt>
                <dd className="min-w-0">
                  <SenderProfilePill
                    senderHandle={payment.senderHandle.replace(/^@+/, "")}
                    avatarUrl={payment.senderAvatarUrl}
                    onClick={() =>
                      void openFazerProfile(
                        payment.senderHandle,
                        { displayName: payment.senderDisplayName, avatarUrl: payment.senderAvatarUrl },
                        setProfileUser,
                      )
                    }
                  />
                </dd>
              </div>
              {payment.claimCode && (
                <div className="flex items-center justify-between gap-3 py-2.5 border-b border-border/50">
                  <dt className="text-muted-foreground shrink-0">Order Id :</dt>
                  <dd className="font-semibold text-foreground fazer-num">#{payment.claimCode}</dd>
                </div>
              )}
              {(payment.requiresPassword || payment.isPrivate || payment.expiryHours) && (
                <div className="flex items-center justify-between gap-3 py-2.5 border-b border-border/50">
                  <dt className="text-muted-foreground shrink-0">Protection :</dt>
                  <dd className="flex items-center gap-1.5 flex-wrap justify-end">
                    {payment.requiresPassword && (
                      <span className="px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-muted/80 text-foreground border border-border/60">
                        Password
                      </span>
                    )}
                    {payment.isPrivate && (
                      <span className="px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-muted/80 text-foreground border border-border/60">
                        Private
                      </span>
                    )}
                    {payment.expiryHours ? (
                      <span className="px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-muted/80 text-foreground border border-border/60">
                        {payment.expiryHours === 24
                          ? "24h Expiry"
                          : payment.expiryHours % 24 === 0
                            ? `${payment.expiryHours / 24}d Expiry`
                            : `${payment.expiryHours}h Expiry`}
                      </span>
                    ) : null}
                  </dd>
                </div>
              )}
              {payment.expiresAt && (
                <div className="flex items-center justify-between gap-3 py-2.5 border-b border-border/50">
                  <dt className="text-muted-foreground shrink-0">Expires :</dt>
                  <dd className="font-semibold text-foreground whitespace-nowrap">
                    {payment.expiresInHours && payment.expiresInHours > 0
                      ? `in ${payment.expiresInHours}h · ${formatDay(payment.expiresAt)}`
                      : formatDay(payment.expiresAt)}
                  </dd>
                </div>
              )}
              <div className="flex items-center justify-between gap-3 py-2.5">
                <dt className="text-muted-foreground shrink-0">Claim Fee :</dt>
                <dd className={cn("text-[12.5px] font-semibold whitespace-nowrap", payment.networkMode === "testnet" ? "text-success" : "text-foreground")}>
                  {claimFeeDisplay(
                    { feeUsdc: payment.fee, feeBps: payment.networkMode === "testnet" ? 0 : Number(FAZER_MAINNET_CLAIM_FEE_BPS), networkMode: payment.networkMode ?? "mainnet" },
                    symbol,
                  ).text}
                </dd>
              </div>
            </motion.dl>
          )}
        </AnimatePresence>
        <button
          type="button"
          onClick={() => setDetailsOpen((v) => !v)}
          aria-expanded={detailsOpen}
          className="mt-2 w-full flex items-center justify-center gap-1 py-1 text-[12px] font-medium text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
        >
          {detailsOpen ? "Hide Details" : "See More Details"}
          <ChevronDown
            className={cn("size-3.5 transition-transform duration-200", detailsOpen && "rotate-180")}
            aria-hidden="true"
          />
        </button>
      </div>

      <div className="surface rounded-[26px] border border-border/80 p-5 sm:p-6 space-y-5 shadow-xs">
        {payment.status === "pending" && (
          <div className="text-center space-y-3 py-1">
            <p className="text-[14px] font-semibold text-foreground">Payment is confirming</p>
            <p className="text-[12.5px] text-muted-foreground">The payment on {payment.networkMode === "testnet" ? "Arc" : "Base"} is confirming. Check again in a few seconds.</p>
            <Button variant="secondary" size="lg" className="w-full rounded-full" onClick={() => void loadPreview()}>
              <RotateCw aria-hidden="true" />
              Check again
            </Button>
          </div>
        )}

        {showPollFailure && (
          <div className="text-center space-y-3 py-1">
            <h3 className="text-[18px] font-bold text-foreground tracking-tight">
              {pollOutcome.kind === "failed" ? "Claim didn't complete" : "Still confirming"}
            </h3>
            <p className="mx-auto max-w-[46ch] text-[13.5px] text-muted-foreground break-words whitespace-pre-wrap">
              {pollOutcome.kind === "failed"
                ? pollOutcome.errorMessage
                : "Fazer checked for a while without seeing the claim settle. The payment is still safe in escrow - check again or retry the claim."}
            </p>
            <div className="flex gap-2.5 pt-1">
              <Button variant="secondary" size="lg" className="flex-1 rounded-full" onClick={checkStatus}>
                <RotateCw aria-hidden="true" />
                Check Status
              </Button>
              <Button size="lg" className="flex-1 rounded-full" onClick={retryClaim}>
                Retry Claim
              </Button>
            </div>
          </div>
        )}

        {showReceipt && payment && (
          <FazerReceiptCard
            title={step === "done" && !settlement.settled ? "Claiming Payment" : "Claimed"}
            subtitle={step === "done"
              ? settlement.settled
                ? `${showUsdc(payment.receive)} ${symbol} delivered${claimedTo ? ` to ${shortAddress(claimedTo)}` : ""} on ${payment.networkMode === "testnet" ? "Arc" : "Base"}.`
                : `${showUsdc(payment.receive)} ${symbol} is being sent${claimedTo ? ` to ${shortAddress(claimedTo)}` : ""} on ${payment.networkMode === "testnet" ? "Arc" : "Base"}.`
              : "This payment has already been claimed."}
            status={step === "done" && !settlement.settled ? "pending" : "confirmed"}
            network={{ name: payment.networkMode === "testnet" ? "Arc Testnet" : "Base", icon: payment.networkMode === "testnet" ? "/brand/arc.svg" : "/brand/base.svg" }}
            networkFee={payment.networkMode === "testnet" ? "Free · Sponsored" : "Base network gas"}
            fazerFee={claimFeeDisplay(
              { feeUsdc: payment.fee, feeBps: payment.networkMode === "testnet" ? 0 : Number(FAZER_MAINNET_CLAIM_FEE_BPS), networkMode: payment.networkMode ?? "mainnet" },
              symbol,
            ).text}
            txHash={{ hash: settlement.txHash, explorerUrl: settlement.explorerUrl, pendingLabel: `Confirming on ${payment.networkMode === "testnet" ? "Arc" : "Base"}...` }}
            expandedRows={[
              { label: "Amount Received", value: <>{showUsdc(payment.receive)} {symbol}</> },
              ...(claimedTo ? [{ label: "Destination", value: claimedTo, copyValue: claimedTo, mono: true }] : []),
              { label: "Timestamp", value: new Date().toLocaleString() },
              { label: "Reference ID", value: payment.id, copyValue: payment.id, mono: true },
            ]}
            onDone={() => (webApp as unknown as { close?: () => void } | null)?.close?.()}
          />
        )}

        {(payment.status === "refunded" || payment.status === "failed") && (
          <div className="text-center space-y-2 py-1">
            <h3 className="text-[18px] font-bold text-foreground tracking-tight">
              {payment.status === "refunded" ? "Returned to sender" : "Transfer didn't go through"}
            </h3>
            <p className="text-[13.5px] text-muted-foreground">
              {payment.status === "refunded"
                ? "Nobody claimed it in time, so the funds went back to the sender."
                : "Nothing is waiting here. The sender can send a new payment."}
            </p>
          </div>
        )}

        {payment.status === "held" && step === "password" && (
          <div className="space-y-4">
            <div className="space-y-1.5 text-center">
              <h3 className="text-[17px] font-bold text-foreground tracking-tight">Enter the claim password</h3>
              <p className="text-[13px] text-muted-foreground">
                The sender set a password for this payment. Enter it here in the app. Never send it in chat.
              </p>
            </div>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void verifyPassword()}
              placeholder="Claim password"
              autoComplete="off"
              className="w-full h-12 rounded-2xl border border-border bg-background px-4 text-[15px] text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            />
            {passwordError && (
              <p className="flex items-start gap-1.5 text-[12.5px] text-destructive">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                {passwordError}
              </p>
            )}
            <Button size="lg" className="w-full rounded-full" disabled={!password || busy} onClick={() => void verifyPassword()}>
              {busy ? "Checking…" : "Unlock payment"}
            </Button>
          </div>
        )}

        {payment.status === "held" && step === "destination" && (
          <div className="space-y-4">
            <div className="space-y-1.5 text-center">
              <h3 className="text-[17px] font-bold text-foreground tracking-tight">Choose where to claim</h3>
              <p className="text-[13px] text-muted-foreground">
                {preview?.canClaimToFazer
                  ? `${showUsdc(payment.receive)} ${symbol} on ${payment.networkMode === "testnet" ? "Arc" : "Base"}. Pick your Fazer wallet or any external ${payment.networkMode === "testnet" ? "Arc" : "Base"} address.`
                  : preview?.signedIn
                    ? `${showUsdc(payment.receive)} ${symbol} on ${payment.networkMode === "testnet" ? "Arc" : "Base"}. Claim to any external ${payment.networkMode === "testnet" ? "Arc" : "Base"} address, or link this Telegram account in Fazer to claim to your Fazer wallet.`
                    : `${showUsdc(payment.receive)} ${symbol} on ${payment.networkMode === "testnet" ? "Arc" : "Base"}. Claim to any external ${payment.networkMode === "testnet" ? "Arc" : "Base"} address, or sign in to Fazer to claim to a Fazer wallet.`}
              </p>
            </div>
            <div className="space-y-2.5">
              {preview?.canClaimToFazer ? (
                <Button
                  size="lg"
                  className="w-full rounded-full"
                  disabled={busy}
                  onClick={() => void claim()}
                >
                  <Wallet aria-hidden="true" />
                  Claim to Fazer Wallet
                </Button>
              ) : null}
              <Button
                variant={preview?.canClaimToFazer ? "secondary" : undefined}
                size="lg"
                className="w-full rounded-full"
                disabled={busy}
                onClick={() => setStep("external")}
              >
                <ExternalLink aria-hidden="true" />
                Claim to External Wallet
              </Button>
              {!preview?.canClaimToFazer ? (
                <Button
                  variant="secondary"
                  size="lg"
                  className="w-full rounded-full"
                  disabled={busy}
                  onClick={() => (preview?.signedIn ? openFazerSettings() : void signIn())}
                >
                  {preview?.signedIn ? "Link Telegram in Fazer" : "Sign in to Fazer"}
                </Button>
              ) : null}
            </div>
            {needsFazerAccount && (
              <div className="rounded-2xl border border-border bg-muted/40 p-4 space-y-3">
                <p className="text-[13px] text-muted-foreground">
                  This Telegram account isn&apos;t linked to a Fazer wallet yet. Sign in to create one, or claim to an
                  external address instead.
                </p>
                <Button size="lg" className="w-full rounded-full" disabled={busy} onClick={() => void signIn()}>
                  Sign in to Fazer
                </Button>
              </div>
            )}
            {submitError && (
              <p className="flex items-start gap-1.5 text-[12.5px] text-destructive">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                {submitError}
              </p>
            )}
          </div>
        )}

        {payment.status === "held" && step === "external" && (
          <div className="space-y-4">
            <div className="space-y-1.5 text-center">
              <h3 className="text-[17px] font-bold text-foreground tracking-tight">External wallet address</h3>
              <p className="text-[13px] text-muted-foreground">
                Paste the public 0x… address to receive {showUsdc(payment.receive)} {symbol} on {payment.networkMode === "testnet" ? "Arc" : "Base"}. No wallet connection or
                signature needed.
              </p>
            </div>
            <input
              type="text"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="0x…"
              autoComplete="off"
              spellCheck={false}
              inputMode="text"
              className="w-full h-12 rounded-2xl border border-border bg-background px-4 fazer-mono text-[13.5px] text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            />
            {addressError && (
              <p className="flex items-start gap-1.5 text-[12.5px] text-destructive">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                {addressError}
              </p>
            )}
            <div className="flex gap-2.5">
              <Button variant="secondary" size="lg" className="flex-1 rounded-full" onClick={() => setStep("destination")}>
                Back
              </Button>
              <Button size="lg" className="flex-1 rounded-full" disabled={!address.trim()} onClick={submitExternal}>
                Continue
              </Button>
            </div>
          </div>
        )}

        {payment.status === "held" && step === "confirm" && (
          <div className="space-y-4">
            <div className="space-y-1.5 text-center">
              <h3 className="text-[17px] font-bold text-foreground tracking-tight">Confirm the destination</h3>
              <p className="text-[13px] text-muted-foreground">Check the network and address before releasing the funds.</p>
            </div>
            <dl className="rounded-2xl border border-border bg-muted/40 p-4 space-y-2.5 text-[13px]">
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">Network</dt>
                <dd className="font-semibold text-foreground">{payment.networkMode === "testnet" ? "Arc" : "Base"} ({symbol})</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">You receive</dt>
                <dd className="font-semibold text-foreground">{showUsdc(payment.receive)} {symbol}</dd>
              </div>
              <div className="flex justify-between items-center gap-3">
                <dt className="text-muted-foreground shrink-0">To address</dt>
                <dd className="flex items-center gap-1 min-w-0">
                  <span className="fazer-mono text-[12px] font-semibold text-foreground whitespace-nowrap">{shortAddress(address)}</span>
                  <button
                    type="button"
                    aria-label="Copy address"
                    className="shrink-0 inline-flex size-6 items-center justify-center rounded-full text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
                    onClick={() => {
                      void navigator.clipboard?.writeText(address).catch(() => {});
                      setAddressCopied(true);
                      setTimeout(() => setAddressCopied(false), 1500);
                    }}
                  >
                    {addressCopied ? <Check className="size-3.5 text-success" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
                  </button>
                </dd>
              </div>
            </dl>
            <p className="text-[12px] text-center text-muted-foreground">
              External transfers are irreversible. Fazer can&apos;t recover funds sent to a wrong address.
            </p>
            {submitError && (
              <p className="flex items-start gap-1.5 text-[12.5px] text-destructive">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                {submitError}
              </p>
            )}
            <div className="flex gap-2.5">
              <Button variant="secondary" size="lg" className="flex-1 rounded-full" disabled={busy} onClick={() => setStep("external")}>
                Back
              </Button>
              <Button size="lg" className="flex-1 rounded-full" disabled={busy} onClick={() => void claim(address)}>
                {busy ? "Claiming…" : <><Check aria-hidden="true" /> Claim {showUsdc(payment.receive)} {symbol}</>}
              </Button>
            </div>
          </div>
        )}
      </div>

      <UserProfileDrawer isOpen={profileUser !== null} onClose={() => setProfileUser(null)} user={profileUser} />
    </div>
  );
}
