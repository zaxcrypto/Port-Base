import type { Payment } from "./api/contract";
import { handleLabel } from "./platforms";

/** How a payment reads in a list: who, what happened, and how loud it should be. */
export interface PaymentLabel {
  /** "@jack", "@alice on Farcaster", or a stand-in when the other side has no linked X account. */
  who: string;
  status: string;
  /** Money out of this wallet is "−", money in is "+". */
  sign: "+" | "−";
  /** `failed` strikes the amount through; `muted` greys out money that came back or never moved. */
  tone: "normal" | "muted" | "failed";
}

export function describePayment(p: Payment): PaymentLabel {
  const sent = p.direction === "sent";
  const who = p.counterparty
    ? handleLabel(p.counterparty.platform, p.counterparty.handle)
    : p.peer
      ? `@${p.peer.username}`
      : sent
        ? "Unknown recipient"
        : "Someone on Fazer";
  const sign = sent ? "−" : "+";

  if (p.status === "failed") return { who, status: "Didn't go through", sign, tone: "failed" };
  if (p.route === "swap") {
    const swapWho = `${p.token ?? "USDC"} to ${p.buyToken}`;
    if (p.status === "pending") return { who: swapWho, status: "Swapping", sign, tone: "normal" };
    return { who: swapWho, status: "Completed", sign, tone: "normal" };
  }
  if (p.route === "direct" || p.route === "fazer" || p.route === "wallet") {
    if (p.status === "pending") return { who, status: sent ? "Sending" : "Arriving", sign, tone: "normal" };
    return { who, status: sent ? "Sent" : "Received", sign, tone: "normal" };
  }
  switch (p.status) {
    case "pending":
      return { who, status: "Sending", sign, tone: "normal" };
    case "held":
      return { who, status: sent ? "Waiting to be claimed" : "Ready for you to claim", sign, tone: "normal" };
    case "claimed":
      return { who, status: "Claimed", sign, tone: "normal" };
    case "refunded":
      return { who, status: sent ? "Came back to you" : "Went back to the sender", sign, tone: "muted" };
  }
}

const sameYear = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const otherYear = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });

/** Builds a single-line Activity row subtitle without repeating "Sent · Sent" or "Received · Received". */
export function formatActivitySubtitle(kind: "Swap" | "Sent" | "Received", status: string, day?: string): string {
  const same = status.trim().toLowerCase() === kind.toLowerCase();
  const head = same ? status : `${kind} · ${status}`;
  return day ? `${head} · ${day}` : head;
}

/** "Oct 9", or "Oct 9, 2025" outside this year. */
export function formatDay(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  return (date.getFullYear() === now.getFullYear() ? sameYear : otherYear).format(date);
}

const HOUR = 60 * 60 * 1000;

/**
 * When an unclaimed payment goes back to the sender, from their side: "Comes back in 29 days". `soon`
 * is true inside the last three days, when it is worth nudging the recipient.
 */
export function comesBack(expiresAt: string, now: Date = new Date()): { text: string; soon: boolean } {
  const left = Date.parse(expiresAt) - now.getTime();
  if (left <= 0) return { text: "Coming back to you now", soon: true };
  const hours = Math.floor(left / HOUR);
  if (hours < 1) return { text: "Comes back within the hour", soon: true };
  if (hours < 48) return { text: `Comes back in ${hours} ${hours === 1 ? "hour" : "hours"}`, soon: true };
  const days = Math.floor(hours / 24);
  return { text: `Comes back in ${days} days`, soon: days < 3 };
}

/**
 * True once an unclaimed payment's claim window has closed and the sender can reclaim it. Matches
 * the refund route's 60-second margin so the button never offers a refund the API would reject.
 */
export function refundReady(expiresAt: string, now: Date = new Date()): boolean {
  return Date.parse(expiresAt) + 60_000 <= now.getTime();
}
