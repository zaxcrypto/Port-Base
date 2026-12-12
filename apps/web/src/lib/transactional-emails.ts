import { eq } from "drizzle-orm";
import { formatUnits } from "viem";
import type { Database } from "@/db/client";
import { users } from "@/db/schema";
import { renderFazerEmailLayout, type RenderedEmail } from "./email-templates";
import { log } from "./log";

/**
 * Multi-asset (USDC + Coinbase B20 tokenized stocks) transactional emails for the five Base
 * Mainnet lifecycle events. Delivery is always best-effort fire-and-forget: a missing Resend
 * key, missing recipient, or network failure must never block or fail a money flow.
 */

const INK = "#0F172A";
const BODY = "#475569";
const MUTED = "#64748B";
const SUCCESS = "#15803D";
const MONO = "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', monospace";
const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

function esc(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function basescanTxUrl(txHash: string): string {
  return `https://basescan.org/tx/${txHash}`;
}

function amountLine(amount: string, token: string, color = INK, prefix = ""): string {
  return `<p style="margin:0 0 24px 0;font-family:${MONO};font-size:28px;font-weight:700;line-height:34px;font-variant-numeric:tabular-nums;color:${color};">${prefix}${esc(amount)} ${esc(token)}</p>`;
}

function detailRow(label: string, value: string): string {
  return [
    "<tr>",
    `<td style="padding:10px 0;font-family:${FONT};font-size:13px;line-height:18px;color:${MUTED};border-bottom:1px solid #E2E8F0;">${esc(label)}</td>`,
    `<td align="right" style="padding:10px 0;font-family:${FONT};font-size:13px;font-weight:600;line-height:18px;color:${INK};border-bottom:1px solid #E2E8F0;">${esc(value)}</td>`,
    "</tr>",
  ].join("");
}

function detailTable(rows: Array<[string, string]>): string {
  return [
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-top:1px solid #E2E8F0;">',
    ...rows.map(([label, value]) => detailRow(label, value)),
    "</table>",
  ].join("");
}

function ctaButton(label: string, href: string): string {
  return [
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:28px;">',
    "<tr>",
    '<td align="left">',
    `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background-color:${INK};color:#FFFFFF;font-family:${FONT};font-size:14px;font-weight:600;line-height:20px;text-decoration:none;padding:12px 24px;border-radius:8px;">${esc(label)}</a>`,
    "</td>",
    "</tr>",
    "</table>",
  ].join("");
}

function txLink(txHash: string): [string, string] {
  return ["Transaction", `${txHash.slice(0, 10)}...${txHash.slice(-6)}`];
}

function layout(heading: string, preheader: string, bodyHtml: string): string {
  return renderFazerEmailLayout({
    preheader,
    heading,
    bodyHtml,
    footerSecurityNote: "Fazer will never ask for your password, passkey, or recovery codes.",
  });
}

/** 1. Sender receipt after a live USDC or B20 stock send completes. */
export function renderPaymentSentEmail(p: {
  amount: string;
  token: string;
  recipient: string;
  txHash: string;
}): RenderedEmail {
  const subject = `Sent ${p.amount} ${p.token} on Base`;
  const txUrl = basescanTxUrl(p.txHash);
  const bodyHtml = [
    `<p style="margin:0 0 20px 0;font-size:15px;line-height:1.6;color:${BODY};">Your payment to ${esc(p.recipient)} completed on Base.</p>`,
    amountLine(p.amount, p.token),
    detailTable([
      ["Recipient", p.recipient],
      ["Asset", p.token],
      ["Network", "Base"],
      txLink(p.txHash),
    ]),
    ctaButton("View on Basescan", txUrl),
  ].join("");
  const text = [
    `You sent ${p.amount} ${p.token} to ${p.recipient} on Base.`,
    `View transaction: ${txUrl}`,
  ].join("\n\n");
  return { subject, html: layout("Payment sent", subject, bodyHtml), text };
}

/** 2. Incoming payment notification with a 1-click claim CTA. */
export function renderIncomingClaimEmail(p: {
  amount: string;
  token: string;
  sender: string;
  claimUrl: string;
  expiresIn: string;
}): RenderedEmail {
  const subject = `${p.sender} sent you ${p.amount} ${p.token} on Fazer`;
  const bodyHtml = [
    `<p style="margin:0 0 20px 0;font-size:15px;line-height:1.6;color:${BODY};">${esc(p.sender)} sent you ${esc(p.token)} on Fazer. Claim it before the escrow window closes.</p>`,
    amountLine(p.amount, p.token, SUCCESS, "+"),
    detailTable([
      ["From", p.sender],
      ["Asset", p.token],
      ["Network", "Base"],
      ["Claim window", p.expiresIn],
    ]),
    ctaButton("Claim now", p.claimUrl),
  ].join("");
  const text = [
    `${p.sender} sent you +${p.amount} ${p.token} on Fazer (Base).`,
    `Claim within ${p.expiresIn} or it returns to the sender: ${p.claimUrl}`,
  ].join("\n\n");
  return { subject, html: layout("Payment waiting for you", subject, bodyHtml), text };
}

/** 3. Claim confirmation for both sides of an escrow claim. */
export function renderClaimConfirmedEmail(p: {
  role: "sender" | "recipient";
  amount: string;
  token: string;
  counterparty: string;
  txHash: string;
}): RenderedEmail {
  const subject =
    p.role === "sender"
      ? `Your ${p.amount} ${p.token} to ${p.counterparty} was claimed`
      : `You claimed ${p.amount} ${p.token} on Base`;
  const intro =
    p.role === "sender"
      ? `${esc(p.counterparty)} claimed the ${esc(p.token)} you escrowed on Base.`
      : `The ${esc(p.token)} from ${esc(p.counterparty)} is now in your Fazer wallet on Base.`;
  const txUrl = basescanTxUrl(p.txHash);
  const bodyHtml = [
    `<p style="margin:0 0 20px 0;font-size:15px;line-height:1.6;color:${BODY};">${intro}</p>`,
    amountLine(p.amount, p.token, p.role === "recipient" ? SUCCESS : INK, p.role === "recipient" ? "+" : ""),
    detailTable([
      [p.role === "sender" ? "Claimed by" : "From", p.counterparty],
      ["Asset", p.token],
      ["Network", "Base"],
      txLink(p.txHash),
    ]),
    ctaButton("View on Basescan", txUrl),
  ].join("");
  const text = [
    p.role === "sender"
      ? `${p.counterparty} claimed your ${p.amount} ${p.token} escrow on Base.`
      : `You claimed +${p.amount} ${p.token} from ${p.counterparty} on Base.`,
    `View transaction: ${txUrl}`,
  ].join("\n\n");
  return { subject, html: layout("Claim confirmed", subject, bodyHtml), text };
}

/** 4. Incoming on-chain deposit detected by the CDP webhook. */
export function renderIncomingDepositEmail(p: {
  amount: string;
  token: string;
  fromAddress: string;
  txHash: string;
}): RenderedEmail {
  const subject = `Deposit received: +${p.amount} ${p.token} on Base`;
  const txUrl = basescanTxUrl(p.txHash);
  const short = `${p.fromAddress.slice(0, 8)}...${p.fromAddress.slice(-4)}`;
  const bodyHtml = [
    `<p style="margin:0 0 20px 0;font-size:15px;line-height:1.6;color:${BODY};">A deposit landed in your Fazer wallet on Base.</p>`,
    amountLine(p.amount, p.token, SUCCESS, "+"),
    detailTable([
      ["From address", short],
      ["Asset", p.token],
      ["Network", "Base"],
      txLink(p.txHash),
    ]),
    ctaButton("View on Basescan", txUrl),
  ].join("");
  const text = [
    `Deposit received: +${p.amount} ${p.token} on Base from ${short}.`,
    `View transaction: ${txUrl}`,
  ].join("\n\n");
  return { subject, html: layout("Deposit received", subject, bodyHtml), text };
}

/** 5. Refund executed back to the sender. */
export function renderRefundExecutedEmail(p: {
  amount: string;
  token: string;
  recipient: string;
  txHash: string;
}): RenderedEmail {
  const subject = `Refund completed: ${p.amount} ${p.token} returned`;
  const txUrl = basescanTxUrl(p.txHash);
  const bodyHtml = [
    `<p style="margin:0 0 20px 0;font-size:15px;line-height:1.6;color:${BODY};">Your unclaimed payment to ${esc(p.recipient)} was returned to your wallet on Base.</p>`,
    amountLine(p.amount, p.token, SUCCESS, "+"),
    detailTable([
      ["Original recipient", p.recipient],
      ["Asset", p.token],
      ["Network", "Base"],
      txLink(p.txHash),
    ]),
    ctaButton("View on Basescan", txUrl),
  ].join("");
  const text = [
    `Refund completed: +${p.amount} ${p.token} returned to your wallet on Base.`,
    `View transaction: ${txUrl}`,
  ].join("\n\n");
  return { subject, html: layout("Refund completed", subject, bodyHtml), text };
}

/**
 * Notification emails (deposit received, payment sent, claim confirmed, refund receipts) are OFF unless
 * TRANSACTIONAL_EMAILS_ENABLED=true. The Resend free plan allows 3,000 mails a month and sign-in codes
 * (email-otp.ts, payment-pin.ts, two-step-alerts.ts send their own) must always have room; every on-chain
 * transfer into a wallet used to cost one mail.
 */
export function transactionalEmailsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.TRANSACTIONAL_EMAILS_ENABLED?.trim().toLowerCase() === "true";
}

export async function sendFazerEmail(params: {
  to: string | null | undefined;
  rendered: RenderedEmail;
}): Promise<{ sent: boolean }> {
  if (!transactionalEmailsEnabled()) return { sent: false };
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const to = params.to?.trim();
  if (!apiKey || !to) {
    log.warn("transactional email skipped: missing RESEND_API_KEY or recipient");
    return { sent: false };
  }
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({
        from: process.env.RESEND_FROM_EMAIL?.trim() || "Fazer <hello@fazer.pro>",
        to,
        subject: params.rendered.subject,
        html: params.rendered.html,
        text: params.rendered.text,
      }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) {
      log.warn("resend delivery failed", { status: res.status });
      return { sent: false };
    }
    return { sent: true };
  } catch (err) {
    log.warn("resend delivery error", { error: err instanceof Error ? err.message : String(err) });
    return { sent: false };
  }
}

/** Looks up the user's email and sends fire-and-forget. Placeholder/empty emails are skipped. */
export function notifyUserEmail(database: Database, userId: string, rendered: RenderedEmail): void {
  // Notification mail is off by default: skip the recipient lookup (a database round trip) entirely.
  if (!transactionalEmailsEnabled()) return;
  void (async () => {
    try {
      const rows = await database.select({ email: users.email }).from(users).where(eq(users.id, userId)).limit(1);
      const email = rows[0]?.email?.trim();
      if (!email || email.includes('placeholder')) return;
      await sendFazerEmail({ to: email, rendered });
    } catch (err) {
      log.warn('notifyUserEmail failed', { error: err instanceof Error ? err.message : String(err) });
    }
  })();
}

/** Base Mainnet refund receipt for the sender; best-effort, a partial row never throws. */
export function notifyMainnetRefundExecuted(
  database: Database,
  userId: string,
  row: { networkMode: string; status: string; refundTxHash: string | null; amountUnits: bigint; tokenDecimals: number; tokenSymbol: string; recipientHandle: string },
): void {
  try {
    if (row.networkMode !== "mainnet" || row.status !== "refunded" || !row.refundTxHash) return;
    notifyUserEmail(database, userId, renderRefundExecutedEmail({
      amount: formatUnits(row.amountUnits, row.tokenDecimals),
      token: row.tokenSymbol,
      recipient: `@${row.recipientHandle}`,
      txHash: row.refundTxHash,
    }));
  } catch {
    // The refund already settled; email is display-only bookkeeping.
  }
}
