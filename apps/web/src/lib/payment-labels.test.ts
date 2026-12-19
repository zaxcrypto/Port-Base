import { describe, expect, it } from "vitest";
import type { Payment } from "./api/contract";
import { comesBack, describePayment, formatActivitySubtitle, formatDay, refundReady } from "./payment-labels";

const base = {
  id: "pay_1",
  direction: "sent",
  amount: "10",
  fee: "0.08",
  counterparty: { platform: "x", handle: "jack", accountId: "12" },
  createdAt: "2026-10-09T10:00:00.000Z",
  txHash: null,
} as const;

const direct = (p: Partial<Payment>): Payment => ({ ...base, route: "direct", status: "completed", claimUrl: null, expiresAt: null, ...p }) as Payment;
const escrow = (p: Partial<Payment>): Payment =>
  ({ ...base, route: "escrow", status: "held", claimUrl: "https://dots.example/claim/x", expiresAt: "2026-11-08T10:00:00.000Z", ...p }) as Payment;

describe("describePayment", () => {
  it("reads direct payments both ways", () => {
    expect(describePayment(direct({}))).toEqual({ who: "@jack", status: "Sent", sign: "−", tone: "normal" });
    expect(describePayment(direct({ direction: "received" }))).toMatchObject({ status: "Received", sign: "+" });
    expect(describePayment(direct({ status: "pending" })).status).toBe("Sending");
  });

  it("names Farcaster recipients as such", () => {
    const toFid = escrow({ counterparty: { platform: "farcaster", handle: "alice", accountId: "3" } });
    expect(describePayment(toFid).who).toBe("@alice on Farcaster");
  });

  it("follows an escrowed payment from held to claimed or refunded", () => {
    expect(describePayment(escrow({})).status).toBe("Waiting to be claimed");
    expect(describePayment(escrow({ status: "claimed" })).status).toBe("Claimed");
    expect(describePayment(escrow({ status: "refunded" }))).toMatchObject({ status: "Came back to you", tone: "muted" });
  });

  it("labels sends to a plain wallet address like a direct send", () => {
    const wallet = (p: Partial<Payment>): Payment =>
      ({
        ...base,
        route: "wallet",
        direction: "sent",
        status: "completed",
        chain: "base",
        to: "0x742d35Cc6634C0532925a3b844Bc9e7595f8b2E1",
        counterparty: null,
        peer: null,
        ...p,
      }) as Payment;
    expect(describePayment(wallet({}))).toMatchObject({ status: "Sent", sign: "−", tone: "normal" });
    expect(describePayment(wallet({ status: "pending" })).status).toBe("Sending");
    expect(describePayment(wallet({ status: "failed" }))).toMatchObject({ status: "Didn't go through", tone: "failed" });
  });

  it("marks failures and covers a missing counterparty", () => {
    expect(describePayment(direct({ status: "failed" }))).toMatchObject({ status: "Didn't go through", tone: "failed" });
    expect(describePayment(direct({ direction: "received", counterparty: null })).who).toBe("Someone on Fazer");
  });

  const fazer = (p: Partial<Payment>): Payment =>
    ({
      ...base,
      route: "fazer",
      status: "completed",
      chain: "arc",
      counterparty: null,
      peer: { username: "sam", avatarUrl: null },
      ...p,
    }) as Payment;

  it("reads Fazer-ID transfers both ways", () => {
    expect(describePayment(fazer({}))).toEqual({ who: "@sam", status: "Sent", sign: "−", tone: "normal" });
    expect(describePayment(fazer({ direction: "received" }))).toMatchObject({ who: "@sam", status: "Received", sign: "+" });
    expect(describePayment(fazer({ status: "pending" }))).toMatchObject({ status: "Sending" });
    expect(describePayment(fazer({ direction: "received", status: "pending" }))).toMatchObject({ status: "Arriving" });
    expect(describePayment(fazer({ status: "failed" }))).toMatchObject({ status: "Didn't go through", tone: "failed" });
  });

  it("names a received payment's Fazer peer when there is no social counterparty", () => {
    expect(
      describePayment(direct({ direction: "received", counterparty: null, peer: { username: "mia", avatarUrl: null } })).who,
    ).toBe("@mia");
  });
});

describe("formatActivitySubtitle", () => {
  it("deduplicates matching Sent and Received labels and appends the day", () => {
    expect(formatActivitySubtitle("Sent", "Sent", "Dec 19")).toBe("Sent · Dec 19");
    expect(formatActivitySubtitle("Received", "Received", "Dec 19")).toBe("Received · Dec 19");
    expect(formatActivitySubtitle("Received", " received ")).toBe(" received ");
  });

  it("keeps distinct swap and escrow statuses readable", () => {
    expect(formatActivitySubtitle("Swap", "Completed")).toBe("Swap · Completed");
    expect(formatActivitySubtitle("Swap", "Swapping")).toBe("Swap · Swapping");
    expect(formatActivitySubtitle("Sent", "Waiting to be claimed")).toBe("Sent · Waiting to be claimed");
    expect(formatActivitySubtitle("Received", "Claimed")).toBe("Received · Claimed");
    expect(formatActivitySubtitle("Sent", "Came back to you")).toBe("Sent · Came back to you");
  });
});

describe("formatDay", () => {
  const now = new Date("2026-10-10T12:00:00.000Z");
  it("drops the year inside this year", () => {
    expect(formatDay("2026-10-09T10:00:00.000Z", now)).toBe("Oct 9");
    expect(formatDay("2025-03-02T10:00:00.000Z", now)).toBe("Mar 2, 2025");
  });
});

describe("comesBack", () => {
  const now = new Date("2026-10-10T12:00:00.000Z");
  const later = (ms: number) => new Date(now.getTime() + ms).toISOString();
  const HOUR = 60 * 60 * 1000;

  it("counts days, then hours, then the last hour", () => {
    expect(comesBack(later(29 * 24 * HOUR + 5 * HOUR), now)).toEqual({ text: "Comes back in 29 days", soon: false });
    expect(comesBack(later(2 * 24 * HOUR + HOUR), now)).toEqual({ text: "Comes back in 2 days", soon: true });
    expect(comesBack(later(30 * HOUR), now)).toEqual({ text: "Comes back in 30 hours", soon: true });
    expect(comesBack(later(HOUR), now)).toEqual({ text: "Comes back in 1 hour", soon: true });
    expect(comesBack(later(20 * 60 * 1000), now)).toEqual({ text: "Comes back within the hour", soon: true });
  });

  it("says it is on its way back once the claim window has closed", () => {
    expect(comesBack(later(-HOUR), now)).toEqual({ text: "Coming back to you now", soon: true });
  });
});

describe("refundReady", () => {
  const now = new Date("2026-10-10T12:00:00.000Z");
  const earlier = (ms: number) => new Date(now.getTime() - ms).toISOString();

  it("tracks the refund route's 60-second margin, not the exact expiry second", () => {
    expect(refundReady(earlier(61_000), now)).toBe(true);
    expect(refundReady(earlier(60_000), now)).toBe(true);
    expect(refundReady(earlier(5_000), now)).toBe(false);
    expect(refundReady(new Date(now.getTime() + 3_600_000).toISOString(), now)).toBe(false);
  });
});
