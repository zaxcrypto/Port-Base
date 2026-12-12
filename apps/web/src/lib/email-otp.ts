import { createHash } from "node:crypto";
import type { Database } from "@/db/client";
import { renderLoginOtpEmail } from "./email-templates";
import { log } from "./log";
import {
  OTP_MAIL_ATTEMPT_TIMEOUT_MS,
  OTP_MAIL_MAX_ATTEMPTS,
  OTP_MAIL_RETRY_DELAY_MS,
} from "./otp-budget";
import { rateLimit } from "./rate-limit";

/**
 * The mailer behind Better Auth's emailOTP plugin (auth.ts): Resend delivers the 6-digit sign-in
 * codes through its REST API, with no SDK. The plugin creates and stores the code before this runs,
 * so this file decides only whether the email leaves, which types we send, and how often one mailbox
 * may be mailed, and delivers it.
 *
 * Fazer only signs in with email codes: it sends nothing for the plugin's "email-verification",
 * "forget-password" and "change-email" types, which no page asks for anyway.
 */

/** Lifetime of a code in seconds; the email and the plugin config (auth.ts) both read this. */
export const OTP_EXPIRES_IN_S = 600;

/** Sends one mailbox may get in the window, counted in Postgres so it holds across instances. */
export const OTP_SEND_LIMIT = 5;
export const OTP_SEND_WINDOW_MS = 10 * 60 * 1000;

const DEFAULT_FROM = "Fazer <login@fazer.pro>";

/** Pseudonymous mailbox tag for logs: first 12 hex chars of sha256(lowercased address). */
const mailboxHash = (email: string): string =>
  createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 12);

/** What the plugin passes to sendVerificationOTP. */
export type OtpToSend = {
  email: string;
  otp: string;
  type: "sign-in" | "email-verification" | "forget-password" | "change-email";
};

/** The env the mailer needs: Resend's key, and optionally the From header. */
export type OtpMailEnv = { RESEND_API_KEY?: string; EMAIL_FROM?: string };

/** Actually puts the email on the wire. Injectable so tests see the code without a Resend key. */
export type DeliverOtp = (env: OtpMailEnv, d: { email: string; otp: string }) => Promise<void>;

/**
 * Builds the plugin's sendVerificationOTP callback. It runs after the plugin has already created
 * (and rotated) the stored code, so it cannot veto which code is current, only whether it is mailed.
 * That is enough: the per-mailbox limit stops a mailbox being bombed, and Better Auth's own limiter
 * already counts sends per IP (auth.ts).
 */
export function createSendVerificationOTP(p: { env: OtpMailEnv; db: Database; deliver?: DeliverOtp }) {
  const deliver = p.deliver ?? sendLoginCodeEmail;
  return async ({ email, otp, type }: OtpToSend): Promise<void> => {
    if (type !== "sign-in") {
      log.warn("email OTP requested for a type Fazer doesn't send; nothing mailed", { type });
      return;
    }
    // The plugin lowercases already; normalize defensively so the limit key and the To header agree.
    const to = email.trim().toLowerCase();
    const sent = await rateLimit(p.db, `otp-send:${to}`, { limit: OTP_SEND_LIMIT, windowMs: OTP_SEND_WINDOW_MS });
    if (!sent.ok) {
      log.warn("email OTP not sent: per-mailbox send limit reached", { mailboxHash: mailboxHash(to) });
      return;
    }
    await deliver(p.env, { email: to, otp });
  };
}

/**
 * Sends the sign-in code through Resend's REST API (POST https://api.resend.com/emails). Throws when
 * the key is missing or Resend refuses, so Better Auth logs the failure; the key and the code are
 * never logged. Bounded timeout + 1 transient retry on network error / 429 / 5xx (never on 2xx).
 * The whole call is capped by OTP_DELIVERY_BUDGET_MS (otp-budget.ts), which the sign-in form's
 * Send Code timeout is derived from - a slow successful retry still reaches code entry.
 */
export async function sendLoginCodeEmail(
  env: OtpMailEnv,
  d: { email: string; otp: string },
  fetchImpl: typeof fetch = fetch,
  opts?: { timeoutMs?: number; retryDelayMs?: number },
): Promise<void> {
  if (!env.RESEND_API_KEY) throw new Error("RESEND_API_KEY is not set");
  const rendered = renderLoginOtpEmail({
    otp: d.otp,
    expiresMinutes: Math.round(OTP_EXPIRES_IN_S / 60),
  });
  const payload = JSON.stringify({
    from: env.EMAIL_FROM || DEFAULT_FROM,
    to: [d.email],
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
  });
  const timeoutMs = opts?.timeoutMs ?? OTP_MAIL_ATTEMPT_TIMEOUT_MS;
  const retryDelayMs = opts?.retryDelayMs ?? OTP_MAIL_RETRY_DELAY_MS;

  let lastError: Error | undefined;
  for (let attempt = 1; attempt <= OTP_MAIL_MAX_ATTEMPTS; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl("https://api.resend.com/emails", {
        method: "POST",
        headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
        body: payload,
        signal: controller.signal,
      });
      // Drain the body either way; only the status is logged, never Resend's answer or the code.
      await res.text().catch(() => "");
      if (res.ok) return;
      const retryable = res.status === 429 || res.status >= 500;
      log.error("Resend refused the sign-in code email", { status: res.status, attempt, retryable });
      lastError = new Error(`Resend send failed (${res.status})`);
      if (!retryable || attempt >= OTP_MAIL_MAX_ATTEMPTS) throw lastError;
    } catch (err) {
      if (err === lastError) throw err;
      const reason = err instanceof Error ? err.message : String(err);
      log.error("Resend sign-in code request failed", { attempt, reason });
      lastError = err instanceof Error ? err : new Error(reason);
      if (attempt >= OTP_MAIL_MAX_ATTEMPTS) throw lastError;
    } finally {
      clearTimeout(timer);
    }
    if (retryDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    }
  }
  throw lastError ?? new Error("Resend send failed");
}
