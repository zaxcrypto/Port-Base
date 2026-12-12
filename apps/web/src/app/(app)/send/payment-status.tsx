"use client";

import { ArrowUpRight, RotateCw, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { AssetTokenIcon } from "@/components/asset-token-icon";
import { AnimatedSuccessBadge } from "@/components/animated-success-badge";
import { EscrowRing } from "@/components/escrow-ring";
import { Button } from "@/components/ui/button";
import { showUsdc, subtractDisplayAmounts } from "@/lib/amount";
import { ApiError, apiRequest } from "@/lib/api/client";
import { APP_LOCK_EVENT } from "@/lib/app-lock-state";
import {
  isPaymentPollBudgetExhausted,
  nextPaymentPollDelayMs,
  notifyAppLockRequired,
  PAYMENT_POLL_INITIAL_DELAY_MS,
} from "@/lib/payment-poll";
import { paymentResponse, type Payment } from "@/lib/api/contract";
import { primaryChainIdForMode } from "@/lib/chain";
import { txUrl } from "@/lib/explorer";
import { useNetworkMode } from "@/lib/network-mode-client";
import { handleLabel, PLATFORM_NAMES } from "@/lib/platforms";
import { cn } from "@/lib/utils";
import { ShareClaimLink } from "./share-claim-link";

type FollowStopReason = null | "locked" | "timeout" | "error";

/** Follows a pending payment through `GET /api/payments/[id]` with bounded exponential backoff and 423 handling. */
function useFollow(initial: Payment): { payment: Payment; stopReason: FollowStopReason; retry: () => void } {
  const [payment, setPayment] = useState(initial);
  const [stopReason, setStopReason] = useState<FollowStopReason>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  useEffect(() => {
    if (stopReason !== "locked" || payment.status !== "pending") return;
    const onAppLockEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ locked?: boolean } | null>).detail;
      if (detail?.locked === false) {
        setStopReason(null);
        setRetryNonce((n) => n + 1);
      }
    };
    window.addEventListener(APP_LOCK_EVENT, onAppLockEvent);
    return () => window.removeEventListener(APP_LOCK_EVENT, onAppLockEvent);
  }, [stopReason, payment.status]);

  useEffect(() => {
    if (payment.status !== "pending") return;
    let cancelled = false;
    let attempts = 0;
    const startedAt = Date.now();
    const controller = new AbortController();

    const poll = async () => {
      attempts += 1;
      try {
        const next = await apiRequest(`/api/payments/${encodeURIComponent(payment.id)}`, paymentResponse, {
          signal: controller.signal,
          cache: "no-store",
        });
        if (cancelled) return;
        setStopReason(null);
        setPayment(next.payment);
        if (next.payment.status !== "pending") return;
      } catch (err) {
        if (cancelled || controller.signal.aborted) return;
        if (err instanceof ApiError && err.status === 423) {
          notifyAppLockRequired();
          setStopReason("locked");
          return;
        }
        if (err instanceof ApiError && (err.status === 401 || err.status === 403 || err.status === 404)) {
          setStopReason("error");
          return;
        }
        if (isPaymentPollBudgetExhausted(attempts, Date.now() - startedAt)) {
          setStopReason("error");
          return;
        }
      }
      if (!cancelled && !isPaymentPollBudgetExhausted(attempts, Date.now() - startedAt)) {
        timer = window.setTimeout(poll, nextPaymentPollDelayMs(attempts));
      } else if (!cancelled) {
        setStopReason("timeout");
      }
    };

    let timer = window.setTimeout(poll, PAYMENT_POLL_INITIAL_DELAY_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [payment.id, payment.status, retryNonce]);

  return {
    payment,
    stopReason,
    retry: () => {
      setStopReason(null);
      setRetryNonce((n) => n + 1);
    },
  };
}

const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });

/** The animated pop-in green check badge: the money arrived or was successfully sent. */
function Arrived() {
  return <AnimatedSuccessBadge size="md" className="mx-auto" />;
}

/** The dot on its way: a soft ring keeps pulsing until the payment settles. */
function Moving() {
  return (
    <span aria-hidden="true" className="relative grid size-20 place-items-center">
      <span className="absolute inset-0 animate-ping rounded-full bg-primary/15 motion-reduce:animate-none" />
      <span className="dot-sphere dot-cast size-12" />
    </span>
  );
}

function Failed() {
  return (
    <span aria-hidden="true" className="grid size-20 place-items-center rounded-full bg-destructive text-white shadow-[0_2px_8px_rgba(200,16,46,0.35),inset_0_1px_1px_rgba(255,255,255,0.35)]">
      <X className="size-9" strokeWidth={2.2} />
    </span>
  );
}

/** What happened to the payment, followed live, with what to do next. */
export function PaymentStatus({
  payment: initial,
  onSendAnother,
  onRetry,
  onDone,
  className,
  inDrawer,
}: {
  payment: Payment;
  onSendAnother: () => void;
  /** Starts a fresh attempt at the same payment. */
  onRetry: () => void;
  /** What Done does instead of going to the wallet, as in the extension's side panel. */
  onDone?: () => void;
  className?: string;
  inDrawer?: boolean;
}) {
  const { payment, stopReason, retry: retryPoll } = useFollow(initial);
  const [networkMode] = useNetworkMode();
  const primaryChain = primaryChainIdForMode(networkMode);
  const chainName = networkMode === "mainnet" ? "Base" : "Arc";
  const who = payment.counterparty ? handleLabel(payment.counterparty.platform, payment.counterparty.handle) : "the recipient";
  // Where they prove the account is theirs to claim: the platform it's on.
  const via = PLATFORM_NAMES[payment.counterparty?.platform ?? "x"];
  // What the recipient gets: the amount minus the Fazer fee the API reports.
  // Decimal-agnostic: amount and fee are display strings in the payment token's own units,
  // so 8-decimal stocks and 18-decimal ETH keep their precision (parseUsdc would truncate them).
  const net = subtractDisplayAmounts(payment.amount, payment.fee);
  const symbol = (payment.token ?? "USDC").toUpperCase();

  let art: React.ReactNode;
  let title: string;
  let body: string;
  if (payment.status === "failed") {
    art = <Failed />;
    title = "Payment didn't go through";
    body = `Your ${showUsdc(payment.amount)} ${symbol} to ${who} wasn't sent. Try again in a moment.`;
  } else if (payment.status === "pending") {
    art = <Moving />;
    title = "Sending…";
    body =
      stopReason === "locked"
        ? "Unlock Fazer to check confirmation status."
        : stopReason === "timeout"
          ? `Still confirming on ${chainName}. Tap Check status or view it in Activity.`
          : stopReason === "error"
            ? "Could not refresh confirmation status. Tap Check status to retry."
            : `This takes a few seconds on ${chainName}.`;
  } else if (payment.route === "direct") {
    art = <Arrived />;
    title = "Successfully Sent";
    body = `${showUsdc(net)} ${symbol} has been sent to ${who}'s wallet on ${chainName}.`;
  } else if (payment.status === "held") {
    art = <EscrowRing symbol={symbol} />;
    title = `Held for ${who}`;
    body = `They can claim ${showUsdc(net)} ${symbol} with ${via} until ${day.format(new Date(payment.expiresAt))}. If they don't, it all comes back to you.`;
  } else if (payment.status === "claimed") {
    art = <Arrived />;
    title = "Successfully Claimed";
    body = `${who} claimed it with ${via}.`;
  } else {
    art = <EscrowRing symbol={symbol} />;
    title = "Back with you";
    body = `${who} didn't claim it in time, so it came back to your wallet.`;
  }

  return (
    <section
      aria-labelledby="status-title"
      className={cn(
        inDrawer
          ? "bg-transparent border-none shadow-none mx-0 rounded-none overflow-visible"
          : "surface mx-4 overflow-hidden rounded-[28px] sm:mx-6",
        className,
      )}
    >
      <div
        aria-live="polite"
        className={cn(
          "flex flex-col items-center text-center",
          inDrawer ? "px-3 pt-2 pb-2" : "px-6 pt-8 pb-7",
        )}
      >
        {art}
        <h2
          id="status-title"
          className={cn(
            "font-bold tracking-tight text-foreground",
            inDrawer ? "mt-3 text-[20px]" : "mt-4 text-[22px] sm:text-[24px]",
          )}
        >
          {title}
        </h2>
        <p className={cn("max-w-[38ch] text-pretty text-muted-foreground", inDrawer ? "mt-1 text-[13px] leading-snug" : "mt-1.5 text-[14px]")}>
          {body}
        </p>

        {/* Structured Transaction Receipt Details (When Succeeded / Claimed / Held) */}
        {payment.status !== "failed" && (
          <div className="w-full mt-5 rounded-[20px] bg-muted/40 dark:bg-muted/30 border border-border/70 p-4 sm:p-4.5 space-y-3 text-left">
            {/* Amount */}
            <div className="flex items-center justify-between text-[13.5px] sm:text-[14px]">
              <span className="text-muted-foreground font-medium">Amount</span>
              <div className="flex items-center gap-1.5 font-bold text-foreground fazer-num">
                <AssetTokenIcon symbol={symbol} size={18} className="size-4.5 select-none shadow-xs" />
                <span>{showUsdc(payment.amount)} {symbol}</span>
              </div>
            </div>

            {/* Network */}
            <div className="flex items-center justify-between text-[13.5px] sm:text-[14px]">
              <span className="text-muted-foreground font-medium">Network</span>
              <span className="font-semibold text-foreground">{chainName}</span>
            </div>

            {/* Sent To Recipient */}
            {payment.counterparty && (
              <div className="flex items-center justify-between text-[13.5px] sm:text-[14px]">
                <span className="text-muted-foreground font-medium">Sent to</span>
                <span className="font-semibold text-foreground">
                  {who}
                </span>
              </div>
            )}

            {/* Tx Hash / Explorer in Electric Cobalt / Primary Blue */}
            {payment.txHash && (
              <div className="flex items-center justify-between text-[13.5px] sm:text-[14px] pt-1 border-t fazer-hairline">
                <span className="text-muted-foreground font-medium">Tx Hash</span>
                <a
                  href={txUrl(payment.txHash, primaryChain, networkMode)}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[13.5px] font-semibold text-[#315cff] hover:text-[#274bd9] dark:text-[#527dff] hover:underline group transition-colors"
                >
                  <span>View on Explorer</span>
                  <ArrowUpRight className="size-3.5 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-transform" />
                </a>
              </div>
            )}
          </div>
        )}

        {payment.route === "escrow" && payment.claimUrl && payment.counterparty && (payment.status === "pending" || payment.status === "held") ? (
          <ShareClaimLink
            platform={payment.counterparty.platform}
            handle={payment.counterparty.handle}
            accountId={payment.counterparty.accountId}
            amount={payment.amount}
            claimUrl={payment.claimUrl}
            inDrawer={inDrawer}
          />
        ) : null}
      </div>

      <div
        className={cn(
          "space-y-1.5",
          inDrawer ? "p-3 pt-1 border-0" : "border-t fazer-hairline p-5 sm:p-6 space-y-2",
        )}
      >
        {payment.status === "failed" ? (
          <Button
            size={inDrawer ? "lg" : "xl"}
            className="w-full bg-theme-btn text-white hover:opacity-95 shadow-sm transition-all font-semibold active:scale-[0.98]"
            onClick={onRetry}
          >
            <RotateCw aria-hidden="true" />
            Try again
          </Button>
        ) : payment.status === "pending" && stopReason ? (
          <Button
            size={inDrawer ? "lg" : "xl"}
            className="w-full bg-theme-btn text-white hover:opacity-95 shadow-sm transition-all font-semibold active:scale-[0.98]"
            onClick={retryPoll}
          >
            <RotateCw aria-hidden="true" />
            Check status
          </Button>
        ) : onDone ? (
          <Button
            size={inDrawer ? "lg" : "xl"}
            className="w-full bg-theme-btn text-white hover:opacity-95 shadow-sm transition-all font-semibold active:scale-[0.98]"
            onClick={onDone}
          >
            Done
          </Button>
        ) : (
          <Button
            asChild
            size={inDrawer ? "lg" : "xl"}
            className="w-full bg-theme-btn text-white hover:opacity-95 shadow-sm transition-all font-semibold active:scale-[0.98]"
          >
            <Link href="/wallet">Done</Link>
          </Button>
        )}
        <Button
          variant="ghost"
          size={inDrawer ? "default" : "lg"}
          className="w-full text-muted-foreground hover:text-foreground"
          onClick={onSendAnother}
        >
          Send another payment
        </Button>
      </div>
    </section>
  );
}
