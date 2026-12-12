import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Database } from "@/db/client";
import { createSendVerificationOTP, sendLoginCodeEmail } from "./email-otp";
import {
  OTP_DELIVERY_BUDGET_MS,
  OTP_MAIL_ATTEMPT_TIMEOUT_MS,
  OTP_MAIL_MAX_ATTEMPTS,
  OTP_MAIL_RETRY_DELAY_MS,
  OTP_SEND_CODE_TIMEOUT_MS,
} from "./otp-budget";
import {
  FAZER_EMAIL_LOGO_URL,
  renderClaimAvailableEmail,
  renderLoginOtpEmail,
  renderPaymentReceivedEmail,
  renderRefundReadyEmail,
} from "./email-templates";

/** A fake fetch that records calls and answers with `result`. */
function recorded(result: Response = new Response("{}", { status: 200 })) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return result;
  }) as typeof fetch;
  return { calls, fetchImpl };
}

const ENV = { RESEND_API_KEY: "re_test_123" };
const CODE = { email: "person@example.com", otp: "123456" };

describe("sendLoginCodeEmail", () => {
  it("POSTs the code to Resend with the bearer key, the default From, and both bodies", async () => {
    const { calls, fetchImpl } = recorded();
    await sendLoginCodeEmail(ENV, CODE, fetchImpl);
    expect(calls).toHaveLength(1);
    const [{ url, init }] = calls;
    expect(url).toBe("https://api.resend.com/emails");
    expect(init?.method).toBe("POST");
    const headers = init?.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer re_test_123");
    expect(headers["content-type"]).toBe("application/json");
    const body = JSON.parse(String(init?.body)) as { from: string; to: string[]; subject: string; html: string; text: string };
    expect(body.from).toBe("Fazer <login@fazer.pro>");
    expect(body.to).toEqual(["person@example.com"]);
    expect(body.subject).toContain("123456");
    expect(body.html).toContain("123456");
    expect(body.html).toContain("Fazer");
    expect(body.text).toContain("123456");
    expect(body.text).toContain("10 minutes");
    expect(body.text).toContain("ignore this email");
  });

  it("sends from EMAIL_FROM when it's set", async () => {
    const { calls, fetchImpl } = recorded();
    await sendLoginCodeEmail({ ...ENV, EMAIL_FROM: "Fazer <no-reply@mail.fazer.pro>" }, CODE, fetchImpl);
    const body = JSON.parse(String(calls[0].init?.body)) as { from: string };
    expect(body.from).toBe("Fazer <no-reply@mail.fazer.pro>");
  });

  it("throws without an API key, and never fetches", async () => {
    const { calls, fetchImpl } = recorded();
    await expect(sendLoginCodeEmail({}, CODE, fetchImpl)).rejects.toThrow(/RESEND_API_KEY/);
    expect(calls).toHaveLength(0);
  });

  it("throws when Resend refuses, so Better Auth logs the failure", async () => {
    const { calls, fetchImpl } = recorded(new Response("invalid key", { status: 422 }));
    await expect(sendLoginCodeEmail(ENV, CODE, fetchImpl, { retryDelayMs: 0 })).rejects.toThrow(/422/);
    expect(calls).toHaveLength(1);
  });

  it("retries once on transient 503/429 and succeeds without double-sending on 2xx", async () => {
    let attempt = 0;
    const fetchImpl = (async () => {
      attempt += 1;
      if (attempt === 1) return new Response("service unavailable", { status: 503 });
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    await sendLoginCodeEmail(ENV, CODE, fetchImpl, { retryDelayMs: 0 });
    expect(attempt).toBe(2);
  });

  it("always answers inside OTP_DELIVERY_BUDGET_MS, even when every attempt stalls", async () => {
    // A fetch that never answers on its own forces the per-attempt AbortController to fire.
    const hungFetch = ((_input: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("The operation was aborted.", "AbortError")),
        );
      })) as typeof fetch;
    const start = Date.now();
    await expect(sendLoginCodeEmail(ENV, CODE, hungFetch, { timeoutMs: 40, retryDelayMs: 10 })).rejects.toThrow();
    expect(Date.now() - start).toBeLessThan(OTP_DELIVERY_BUDGET_MS);
    // The budget constants really do bound the defaults the production mailer runs with.
    expect(OTP_DELIVERY_BUDGET_MS).toBe(
      OTP_MAIL_MAX_ATTEMPTS * OTP_MAIL_ATTEMPT_TIMEOUT_MS + OTP_MAIL_RETRY_DELAY_MS,
    );
  });

  it("the sign-in form waits out the full delivery budget on Send Code", () => {
    // Client timeout must cover the mailer's bounded retries plus the auth/plugin/DB work around
    // it - a code delivered after the form gives up is a code the user can never enter.
    expect(OTP_SEND_CODE_TIMEOUT_MS).toBeGreaterThan(OTP_DELIVERY_BUDGET_MS + 2_000);
    const form = readFileSync(resolve(process.cwd(), "src/app/sign-in/sign-in-form.tsx"), "utf8");
    const sendCall = form.slice(form.indexOf('"/api/auth/email-otp/send-verification-otp"'));
    expect(sendCall.slice(0, 400)).toContain("OTP_SEND_CODE_TIMEOUT_MS");
  });
});

describe("createSendVerificationOTP", () => {
  it("mails nothing for OTP types Fazer doesn't send", async () => {
    const deliver = vi.fn();
    // These paths return before the per-mailbox limit touches the database, so a stand-in is enough.
    const send = createSendVerificationOTP({ env: ENV, db: {} as Database, deliver });
    await send({ email: "a@b.co", otp: "123456", type: "forget-password" });
    await send({ email: "a@b.co", otp: "123456", type: "email-verification" });
    await send({ email: "a@b.co", otp: "123456", type: "change-email" });
    expect(deliver).not.toHaveBeenCalled();
  });
});

describe("Fazer transactional email templates (Stripe/Linear-grade layout + Gmail Copy Code)", () => {
  it("renders OTP as a single contiguous 6-digit string on a pure-white canvas with a hosted PNG logo and no SVG/base64", () => {
    const email = renderLoginOtpEmail({ otp: "482910", expiresMinutes: 10 });
    expect(email.subject).toBe("482910 is your Fazer sign-in code");
    // Email-safe table layout: pure-white canvas, 520px left-aligned container, hairline dividers
    expect(email.html).toContain("<table role=\"presentation\"");
    expect(email.html).toContain("background-color:#FFFFFF");
    expect(email.html).toContain("max-width:520px;margin:0 auto;text-align:left");
    expect(email.html).toContain("border-bottom:1px solid #EAECF0");
    expect(email.html).toContain("border-top:1px solid #EAECF0");
    expect(email.html).not.toContain("#F6F7F9");
    // Top-left brand lockup: 28x28 PNG + bold wordmark, zero inline SVG or base64
    expect(email.html).toContain(`src="${FAZER_EMAIL_LOGO_URL}"`);
    expect(email.html).toContain('width="28" height="28"');
    expect(email.html).toContain("border-radius:7px");
    expect(email.html).not.toContain("<svg");
    expect(email.html).not.toContain("data:image");
    // Left-aligned heading + subcopy + OTP card tokens
    expect(email.html).toContain("Sign in to Fazer");
    expect(email.html).toContain("Enter this verification code to continue to your account.");
    expect(email.html).toContain("background-color:#F8FAFC;border:1px solid #E2E8F0;border-radius:12px");
    expect(email.html).toContain("Verification code");
    expect(email.html).toContain("Expires in 10 minutes");
    // Gmail native Copy Code & iOS AutoFill: contiguous 6 digits inside one element, spaced only via CSS
    expect(email.html).toContain(">482910</div>");
    expect(email.html).toContain("letter-spacing:0.28em");
    expect(email.html).toContain("font-variant-numeric:tabular-nums");
    expect(email.html).toContain("font-size:32px;font-weight:700");
    expect(email.html).not.toContain("4 8 2");
    expect(email.html).not.toContain("482-910");
    // Security note + footer + plain-text fallback
    expect(email.html).toContain("Didn't request this? You can safely ignore this email");
    expect(email.html).toContain("Never share this code. Fazer will never ask for it.");
    expect(email.text).toContain("482910");
    expect(email.text).toContain("Never share this code. Fazer will never ask for it.");
  });

  it("aligns payment received, claim available, and refund ready templates to the shared Fazer card wrapper", () => {
    const received = renderPaymentReceivedEmail({
      amountUsdc: "250.00",
      senderLabel: "@alice",
      chainLabel: "Arc Network",
      actionUrl: "https://fazer.pro/activity",
    });
    expect(received.html).toContain("<table role=\"presentation\"");
    expect(received.html).toContain("max-width:520px;margin:0 auto;text-align:left");
    expect(received.html).toContain(FAZER_EMAIL_LOGO_URL);
    expect(received.html).toContain("color:#15803D");
    expect(received.html).toContain("+250.00 USDC");
    expect(received.html).toContain("https://fazer.pro/activity");
    expect(received.text).toContain("+250.00 USDC");

    const claim = renderClaimAvailableEmail({
      amountUsdc: "100.00",
      senderLabel: "@bob",
      claimCode: "1234567",
      expiresLabel: "24 hours",
      claimUrl: "https://fazer.pro/claim/tok_123",
    });
    expect(claim.html).toContain(FAZER_EMAIL_LOGO_URL);
    expect(claim.html).toContain("100.00 USDC");
    expect(claim.html).toContain("#1234567");
    expect(claim.html).toContain("https://fazer.pro/claim/tok_123");

    const refund = renderRefundReadyEmail({
      amountUsdc: "50.00",
      recipientLabel: "@charlie",
      refundUrl: "https://fazer.pro/refunds",
    });
    expect(refund.html).toContain(FAZER_EMAIL_LOGO_URL);
    expect(refund.html).toContain("+50.00 USDC");
    expect(refund.html).toContain("https://fazer.pro/refunds");
    expect(refund.text).toContain("https://fazer.pro/refunds");
  });
});

describe("mailbox privacy in logs", () => {
  it("the per-mailbox limit log carries a hash, never the raw address", async () => {
    const warns: string[] = [];
    const warnSpy = vi.spyOn(console, "warn").mockImplementation((...a: unknown[]) => warns.push(JSON.stringify(a)));
    // A stand-in db that makes the limiter count sends and refuse the 6th.
    const db = {} as Database;
    const deliver = vi.fn();
    const send = createSendVerificationOTP({ env: ENV, db, deliver });
    // Six sign-in requests in a row: the 6th hits the per-mailbox limit (real rateLimit counts in memory only if db fails; here db() inside rateLimit throws on the stand-in, so the in-memory fallback counts).
    for (let i = 0; i < 6; i += 1) {
      await send({ email: "person@example.com", otp: "123456", type: "sign-in" });
    }
    warnSpy.mockRestore();
    const joined = warns.join(" ");
    expect(joined).toContain("mailboxHash");
    expect(joined).not.toContain("person@example.com");
  });
});
