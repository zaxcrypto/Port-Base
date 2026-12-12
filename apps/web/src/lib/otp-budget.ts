/**
 * Shared Send Code delivery budget. The server-side mailer (email-otp.ts) and the sign-in form
 * both read these so the client's wait always covers the mailer's bounded retries plus the
 * auth/plugin/DB work around it - a code that arrives after the form gives up is a code the
 * user can never enter.
 */

/** Per-attempt Resend timeout. */
export const OTP_MAIL_ATTEMPT_TIMEOUT_MS = 6_000;
/** Resend is retried once on transient failure. */
export const OTP_MAIL_MAX_ATTEMPTS = 2;
/** Pause between Resend attempts. */
export const OTP_MAIL_RETRY_DELAY_MS = 350;

/** Worst-case time sendLoginCodeEmail spends before answering: attempts + the delay between them. */
export const OTP_DELIVERY_BUDGET_MS =
  OTP_MAIL_MAX_ATTEMPTS * OTP_MAIL_ATTEMPT_TIMEOUT_MS + OTP_MAIL_RETRY_DELAY_MS;

/**
 * The sign-in form's Send Code wait: the delivery budget plus slack for the Better Auth plugin,
 * the rate-limit row and pooler warm-up around the mailer.
 */
export const OTP_SEND_CODE_TIMEOUT_MS = OTP_DELIVERY_BUDGET_MS + 5_650;
