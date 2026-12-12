/**
 * Fazer transactional email templates (OTP sign-in + payment/claim/refund notifications).
 *
 * Stripe/Linear-grade, left-aligned, pure-white design. Email-safe table layout with inline CSS
 * (Gmail Web/Mobile, Apple Mail, Outlook), hosted HTTPS PNG logo (no inline SVG or base64), and
 * Gmail-native "Copy code" / iOS AutoFill OTP formatting (single contiguous digit string spaced
 * purely via CSS letter-spacing).
 */

export const FAZER_EMAIL_SITE_URL = "https://fazer.pro";
export const FAZER_EMAIL_LOGO_URL = `${FAZER_EMAIL_SITE_URL}/apple-icon.png`;

const FONT_STACK =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const MONO_STACK =
  "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', monospace";

// Canonical Fazer Design System tokens (docs/FAZER_DESIGN_SYSTEM.md)
const COLORS = {
  canvas: "#FFFFFF",
  subtleBg: "#F8FAFC",
  subtleBorder: "#E2E8F0",
  divider: "#EAECF0",
  ink: "#0F172A",
  body: "#475569",
  muted: "#64748B",
  faint: "#94A3B8",
  ctaBg: "#0F172A",
  ctaText: "#FFFFFF",
  success: "#15803D",
} as const;

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function safeHttpsUrl(url: string | undefined, fallback: string): string {
  if (!url) return fallback;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.toString();
  } catch {
    // fall through
  }
  return fallback;
}

/**
 * Shared left-aligned, pure-white canvas wrapper for all Fazer transactional emails:
 * top-left brand lockup over a hairline divider, left-aligned heading, body, then a
 * hairline footer divider with the muted security line.
 */
export function renderFazerEmailLayout(p: {
  preheader: string;
  heading: string;
  bodyHtml: string;
  footerSecurityNote?: string;
}): string {
  const securityNote = p.footerSecurityNote
    ? `&nbsp;&middot;&nbsp;${escapeHtml(p.footerSecurityNote)}`
    : "";

  return [
    "<!DOCTYPE html>",
    '<html lang="en" xmlns="http://www.w3.org/1999/xhtml">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1.0">',
    '<meta name="x-apple-disable-message-reformatting">',
    `<title>${escapeHtml(p.heading)}</title>`,
    "</head>",
    `<body style="margin:0;padding:0;background-color:${COLORS.canvas};font-family:${FONT_STACK};-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale;color:${COLORS.ink};">`,
    // Hidden inbox preview text
    `<div style="display:none;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">${escapeHtml(p.preheader)}</div>`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:${COLORS.canvas};">`,
    "<tr>",
    '<td align="center" style="padding:40px 20px;">',
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px;margin:0 auto;text-align:left;">`,
    // Top-left brand lockup + hairline divider
    "<tr>",
    `<td style="padding-bottom:24px;border-bottom:1px solid ${COLORS.divider};">`,
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0">',
    "<tr>",
    '<td style="vertical-align:middle;padding-right:10px;">',
    `<a href="${FAZER_EMAIL_SITE_URL}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">`,
    `<img src="${FAZER_EMAIL_LOGO_URL}" alt="Fazer" width="28" height="28" style="display:block;width:28px;height:28px;border-radius:7px;border:0;" />`,
    "</a>",
    "</td>",
    `<td style="vertical-align:middle;font-family:${FONT_STACK};font-size:18px;font-weight:700;letter-spacing:-0.02em;color:${COLORS.ink};">`,
    "Fazer",
    "</td>",
    "</tr>",
    "</table>",
    "</td>",
    "</tr>",
    // Left-aligned heading
    "<tr>",
    `<td style="padding-top:32px;padding-bottom:8px;font-family:${FONT_STACK};font-size:22px;font-weight:600;letter-spacing:-0.02em;line-height:1.3;color:${COLORS.ink};">`,
    escapeHtml(p.heading),
    "</td>",
    "</tr>",
    // Main body
    "<tr>",
    `<td style="padding-bottom:32px;font-family:${FONT_STACK};">`,
    p.bodyHtml,
    "</td>",
    "</tr>",
    // Hairline footer divider + muted security line
    "<tr>",
    `<td style="padding-top:20px;border-top:1px solid ${COLORS.divider};font-family:${FONT_STACK};font-size:12px;line-height:1.6;color:${COLORS.faint};">`,
    `Fazer &middot; <a href="${FAZER_EMAIL_SITE_URL}" target="_blank" rel="noopener noreferrer" style="color:${COLORS.muted};text-decoration:none;font-weight:500;">fazer.pro</a>${securityNote}`,
    "</td>",
    "</tr>",
    "</table>",
    "</td>",
    "</tr>",
    "</table>",
    "</body>",
    "</html>",
  ].join("");
}

function renderCtaButton(label: string, href: string): string {
  const safeHref = safeHttpsUrl(href, FAZER_EMAIL_SITE_URL);
  return [
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:28px;">',
    "<tr>",
    '<td align="left">',
    `<a href="${escapeHtml(safeHref)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background-color:${COLORS.ctaBg};color:${COLORS.ctaText};font-family:${FONT_STACK};font-size:14px;font-weight:600;line-height:20px;text-decoration:none;padding:12px 24px;border-radius:8px;">`,
    escapeHtml(label),
    "</a>",
    "</td>",
    "</tr>",
    "</table>",
  ].join("");
}

function renderDetailRow(label: string, value: string, valueColor: string = COLORS.ink): string {
  return [
    "<tr>",
    `<td style="padding:10px 0;font-family:${FONT_STACK};font-size:13px;line-height:18px;color:${COLORS.muted};border-bottom:1px solid ${COLORS.subtleBorder};">${escapeHtml(label)}</td>`,
    `<td align="right" style="padding:10px 0;font-family:${FONT_STACK};font-size:13px;font-weight:600;line-height:18px;color:${valueColor};border-bottom:1px solid ${COLORS.subtleBorder};">${escapeHtml(value)}</td>`,
    "</tr>",
  ].join("");
}

function renderAmount(amountUsdc: string, color: string = COLORS.ink, prefix = ""): string {
  return `<p style="margin:0 0 24px 0;font-family:${MONO_STACK};font-size:28px;font-weight:700;line-height:34px;font-variant-numeric:tabular-nums;color:${color};">${prefix}${escapeHtml(amountUsdc)} USDC</p>`;
}

/**
 * Sign-in verification OTP email (`login@fazer.pro`).
 * Keeps the 6-digit code as ONE contiguous text node spaced purely via CSS `letter-spacing: 0.28em`
 * so Gmail native "Copy code" and iOS AutoFill detect and copy it cleanly.
 */
export function renderLoginOtpEmail(p: { otp: string; expiresMinutes?: number }): RenderedEmail {
  const code = p.otp.trim();
  const expiresMinutes = p.expiresMinutes ?? 10;
  const expiresText = `${expiresMinutes} minutes`;
  const subject = `${code} is your Fazer sign-in code`;

  const bodyHtml = [
    `<p style="margin:0 0 24px 0;font-size:15px;line-height:1.6;color:${COLORS.body};">`,
    "Enter this verification code to continue to your account.",
    "</p>",
    // Crisp OTP card
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:${COLORS.subtleBg};border:1px solid ${COLORS.subtleBorder};border-radius:12px;margin-bottom:24px;">`,
    "<tr>",
    '<td style="padding:24px 28px;">',
    `<div style="font-family:${FONT_STACK};font-size:11px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:${COLORS.muted};margin-bottom:10px;">`,
    "Verification code",
    "</div>",
    `<div style="font-family:${MONO_STACK};font-size:32px;font-weight:700;letter-spacing:0.28em;line-height:1.2;color:${COLORS.ink};font-variant-numeric:tabular-nums;">`,
    escapeHtml(code),
    "</div>",
    `<div style="font-family:${FONT_STACK};font-size:12px;color:${COLORS.muted};margin-top:12px;">`,
    `Expires in ${escapeHtml(expiresText)} &middot; One-time use`,
    "</div>",
    "</td>",
    "</tr>",
    "</table>",
    // Security note
    `<p style="margin:0;font-size:13px;line-height:1.6;color:${COLORS.muted};">`,
    "Didn't request this? You can safely ignore this email - your account and funds remain protected.",
    "</p>",
  ].join("");

  const html = renderFazerEmailLayout({
    preheader: `Your Fazer verification code is ${code}. Expires in ${expiresText}.`,
    heading: "Sign in to Fazer",
    bodyHtml,
    footerSecurityNote: "Never share this code. Fazer will never ask for it.",
  });

  const text = [
    `Your Fazer sign-in code is ${code}.`,
    `Enter it to continue to your account. It expires in ${expiresText}.`,
    "Never share this code. Fazer will never ask for it.",
    "Didn't request this? You can safely ignore this email - your account and funds remain protected.",
  ].join("\n\n");

  return { subject, html, text };
}

/** Payment received notification email (aligned to the shared Fazer layout). */
export function renderPaymentReceivedEmail(p: {
  amountUsdc: string;
  senderLabel: string;
  chainLabel?: string;
  actionUrl?: string;
}): RenderedEmail {
  const ctaUrl = safeHttpsUrl(p.actionUrl, `${FAZER_EMAIL_SITE_URL}/activity`);
  const subject = `You received ${p.amountUsdc} USDC on Fazer`;

  const bodyHtml = [
    `<p style="margin:0 0 20px 0;font-size:15px;line-height:1.6;color:${COLORS.body};">${escapeHtml(p.senderLabel)} sent you USDC on Fazer.</p>`,
    renderAmount(p.amountUsdc, COLORS.success, "+"),
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-top:1px solid ${COLORS.subtleBorder};">`,
    renderDetailRow("From", p.senderLabel),
    renderDetailRow("Network", p.chainLabel ?? "Arc Network"),
    "</table>",
    renderCtaButton("View in Fazer", ctaUrl),
  ].join("");

  const html = renderFazerEmailLayout({
    preheader: `You received +${p.amountUsdc} USDC from ${p.senderLabel} on Fazer.`,
    heading: "Payment received",
    bodyHtml,
    footerSecurityNote: "Fazer will never ask for your password, passkey, or recovery codes.",
  });

  const text = [
    `You received +${p.amountUsdc} USDC from ${p.senderLabel} on Fazer (${p.chainLabel ?? "Arc Network"}).`,
    `View activity: ${ctaUrl}`,
  ].join("\n\n");

  return { subject, html, text };
}

/** Claim available notification email (aligned to the shared Fazer layout). */
export function renderClaimAvailableEmail(p: {
  amountUsdc: string;
  senderLabel: string;
  claimCode?: string;
  expiresLabel?: string;
  claimUrl?: string;
}): RenderedEmail {
  const ctaUrl = safeHttpsUrl(p.claimUrl, `${FAZER_EMAIL_SITE_URL}/claim`);
  const subject = `Claim ${p.amountUsdc} USDC sent by ${p.senderLabel} on Fazer`;

  const bodyHtml = [
    `<p style="margin:0 0 20px 0;font-size:15px;line-height:1.6;color:${COLORS.body};">${escapeHtml(p.senderLabel)} sent you USDC on Fazer.</p>`,
    renderAmount(p.amountUsdc),
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-top:1px solid ${COLORS.subtleBorder};">`,
    ...(p.claimCode ? [renderDetailRow("Claim code", `#${p.claimCode}`)] : []),
    ...(p.expiresLabel ? [renderDetailRow("Expires", p.expiresLabel)] : []),
    "</table>",
    renderCtaButton("Claim USDC", ctaUrl),
  ].join("");

  const html = renderFazerEmailLayout({
    preheader: `${p.senderLabel} sent you ${p.amountUsdc} USDC. Claim it on Fazer.`,
    heading: "You have USDC to claim",
    bodyHtml,
    footerSecurityNote: "Always verify the URL is fazer.pro before signing in or claiming.",
  });

  const text = [
    `${p.senderLabel} sent you ${p.amountUsdc} USDC on Fazer.`,
    ...(p.claimCode ? [`Claim code: #${p.claimCode}`] : []),
    ...(p.expiresLabel ? [`Expires: ${p.expiresLabel}`] : []),
    `Claim now: ${ctaUrl}`,
  ].join("\n\n");

  return { subject, html, text };
}

/** Refund ready notification email (aligned to the shared Fazer layout). */
export function renderRefundReadyEmail(p: {
  amountUsdc: string;
  recipientLabel: string;
  refundUrl?: string;
}): RenderedEmail {
  const ctaUrl = safeHttpsUrl(p.refundUrl, `${FAZER_EMAIL_SITE_URL}/refunds`);
  const subject = `Your ${p.amountUsdc} USDC refund is ready on Fazer`;

  const bodyHtml = [
    `<p style="margin:0 0 20px 0;font-size:15px;line-height:1.6;color:${COLORS.body};">Your unclaimed payment to ${escapeHtml(p.recipientLabel)} has expired and is ready to refund.</p>`,
    renderAmount(p.amountUsdc, COLORS.success, "+"),
    renderCtaButton("Open Refunds", ctaUrl),
  ].join("");

  const html = renderFazerEmailLayout({
    preheader: `Your unclaimed ${p.amountUsdc} USDC payment to ${p.recipientLabel} is ready to refund.`,
    heading: "Refund ready",
    bodyHtml,
    footerSecurityNote: "Refunds only return to the original sender wallet on Fazer.",
  });

  const text = [
    `Your unclaimed payment of ${p.amountUsdc} USDC to ${p.recipientLabel} has expired and is ready to refund.`,
    `Open Refunds: ${ctaUrl}`,
  ].join("\n\n");

  return { subject, html, text };
}

/** Payment PIN reset OTP email (shares the Stripe/Linear left-aligned pure-white layout). */
export function renderPinResetOtpEmail(p: { otp: string; expiresMinutes?: number }): RenderedEmail {
  const code = p.otp.trim();
  const expiresMinutes = p.expiresMinutes ?? 10;
  const expiresText = `${expiresMinutes} minutes`;
  const subject = `${code} is your Fazer PIN reset code`;

  const bodyHtml = [
    `<p style="margin:0 0 24px 0;font-size:15px;line-height:1.6;color:${COLORS.body};">`,
    "Enter this verification code in Fazer to reset your 6-digit Payment PIN.",
    "</p>",
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:${COLORS.subtleBg};border:1px solid ${COLORS.subtleBorder};border-radius:12px;margin-bottom:24px;">`,
    "<tr>",
    '<td style="padding:24px 28px;">',
    `<div style="font-family:${FONT_STACK};font-size:11px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:${COLORS.muted};margin-bottom:10px;">`,
    "Reset code",
    "</div>",
    `<div style="font-family:${MONO_STACK};font-size:32px;font-weight:700;letter-spacing:0.28em;line-height:1.2;color:${COLORS.ink};font-variant-numeric:tabular-nums;">`,
    escapeHtml(code),
    "</div>",
    `<div style="font-family:${FONT_STACK};font-size:12px;color:${COLORS.muted};margin-top:12px;">`,
    `Expires in ${escapeHtml(expiresText)} &middot; One-time use`,
    "</div>",
    "</td>",
    "</tr>",
    "</table>",
    `<p style="margin:0;font-size:13px;line-height:1.6;color:${COLORS.muted};">`,
    "Didn't request a PIN reset? You can safely ignore this email - your PIN and funds remain protected.",
    "</p>",
  ].join("");

  const html = renderFazerEmailLayout({
    preheader: `Your Fazer PIN reset code is ${code}. Expires in ${expiresText}.`,
    heading: "Reset your Payment PIN",
    bodyHtml,
    footerSecurityNote: "Never share this code. Fazer will never ask for it.",
  });

  const text = [
    `Your Fazer Payment PIN reset code is ${code}.`,
    `It expires in ${expiresText}.`,
    "Never share this code. Fazer will never ask for it.",
    "Didn't request a PIN reset? You can safely ignore this email - your PIN and funds remain protected.",
  ].join("\n\n");

  return { subject, html, text };
}

/** Security alert email sent immediately after a Payment PIN reset activates the 24-hour outbound cooldown. */
export function renderPinResetCooldownAlertEmail(p: { cooldownHours?: number; securityUrl?: string } = {}): RenderedEmail {
  const hours = p.cooldownHours ?? 24;
  const securityUrl = p.securityUrl ?? "https://fazer.pro/settings";
  const subject = `Security alert: Payment PIN reset - outbound transfers paused for ${hours}h`;

  const bodyHtml = [
    `<p style="margin:0 0 20px 0;font-size:15px;line-height:1.6;color:${COLORS.body};">`,
    "Your 6-digit Fazer Payment PIN was just reset.",
    "</p>",
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#FFFBEB;border:1px solid #FDE68A;border-radius:12px;margin-bottom:24px;">`,
    "<tr>",
    '<td style="padding:20px 24px;">',
    `<div style="font-family:${FONT_STACK};font-size:12px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#B45309;margin-bottom:8px;">`,
    `${hours}-Hour Outbound Transfer Cooldown Active`,
    "</div>",
    `<p style="margin:0;font-size:14px;line-height:1.6;color:#78350F;">`,
    `For your protection, outbound transfers and external bridges are paused for ${hours} hours. Moving funds between your own Fazer wallets and claiming incoming payments remain available.`,
    "</p>",
    "</td>",
    "</tr>",
    "</table>",
    `<p style="margin:0 0 20px 0;font-size:14px;line-height:1.6;color:${COLORS.body};">`,
    "If you did not reset your Payment PIN, lock down your account immediately in Fazer Security Settings and review your active sessions.",
    "</p>",
    `<a href="${escapeHtml(securityUrl)}" style="display:inline-block;padding:12px 22px;border-radius:999px;background-color:${COLORS.ink};color:#FFFFFF;font-size:14px;font-weight:600;text-decoration:none;">Review Security Settings</a>`,
  ].join("");

  const html = renderFazerEmailLayout({
    preheader: `Your Fazer Payment PIN was reset. Outbound transfers are paused for ${hours} hours.`,
    heading: "Your Payment PIN was reset",
    bodyHtml,
    footerSecurityNote: "You received this mandatory security alert because your Payment PIN was reset.",
  });

  const text = [
    "Your 6-digit Fazer Payment PIN was just reset.",
    `For your protection, outbound transfers and external bridges are paused for ${hours} hours. Moving funds between your own Fazer wallets and claiming incoming payments remain available.`,
    `If you did not authorize this reset, review your active sessions and security settings immediately: ${securityUrl}`,
  ].join("\n\n");

  return { subject, html, text };
}

/**
 * A mandatory security alert for Two-Step Verification events (enabled, password changed/reset,
 * disabled, Telegram re-linked). Sent to the account email; a parallel copy goes to the bound
 * Telegram account through the bot.
 */
export function renderTwoStepSecurityAlertEmail(p: {
  event: string;
  detail: string;
  cooldown?: boolean;
  securityUrl?: string;
}): RenderedEmail {
  const securityUrl = p.securityUrl ?? "https://fazer.pro/settings";
  const subject = `Security alert: ${p.event}`;

  const cooldownHtml = p.cooldown
    ? [
        `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#FFFBEB;border:1px solid #FDE68A;border-radius:12px;margin-bottom:24px;">`,
        "<tr>",
        '<td style="padding:20px 24px;">',
        `<div style="font-family:${FONT_STACK};font-size:12px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#B45309;margin-bottom:8px;">`,
        "24-Hour Outbound Transfer Cooldown Active",
        "</div>",
        `<p style="margin:0;font-size:14px;line-height:1.6;color:#78350F;">`,
        "For your protection, outbound transfers and external bridges are paused for 24 hours. Moving funds between your own Fazer wallets and claiming incoming payments remain available.",
        "</p>",
        "</td>",
        "</tr>",
        "</table>",
      ].join("")
    : "";

  const bodyHtml = [
    `<p style="margin:0 0 20px 0;font-size:15px;line-height:1.6;color:${COLORS.body};">`,
    escapeHtml(p.detail),
    "</p>",
    cooldownHtml,
    `<p style="margin:0 0 20px 0;font-size:14px;line-height:1.6;color:${COLORS.body};">`,
    "If you did not do this, lock down your account immediately in Fazer Security Settings and review your active sessions.",
    "</p>",
    `<a href="${escapeHtml(securityUrl)}" style="display:inline-block;padding:12px 22px;border-radius:999px;background-color:${COLORS.ink};color:#FFFFFF;font-size:14px;font-weight:600;text-decoration:none;">Review Security Settings</a>`,
  ].join("");

  const html = renderFazerEmailLayout({
    preheader: `${p.event} - if this wasn't you, review your security settings now.`,
    heading: p.event,
    bodyHtml,
    footerSecurityNote: "You received this mandatory security alert because a Two-Step Verification setting changed on your account.",
  });

  const text = [
    p.detail,
    ...(p.cooldown
      ? ["For your protection, outbound transfers and external bridges are paused for 24 hours. Moving funds between your own Fazer wallets and claiming incoming payments remain available."]
      : []),
    `If you did not authorize this, review your active sessions and security settings immediately: ${securityUrl}`,
  ].join("\n\n");

  return { subject, html, text };
}
