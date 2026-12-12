import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  basescanTxUrl,
  notifyUserEmail,
  renderClaimConfirmedEmail,
  renderIncomingClaimEmail,
  renderIncomingDepositEmail,
  renderPaymentSentEmail,
  renderRefundExecutedEmail,
  sendFazerEmail,
  transactionalEmailsEnabled,
} from "./transactional-emails";
import type { Database } from "@/db/client";
import type { RenderedEmail } from "./email-templates";

const TX = "0xabc123def4567890abc123def4567890abc123def4567890abc123def4567890";
const RECIPIENT_ADDR = "0x4f807D32c46008B83Bc624bEaB44859db066c67F";

const emDash = String.fromCharCode(0x2014);
const enDash = String.fromCharCode(0x2013);

function expectClean(rendered: RenderedEmail, token: string, requireBasescan = true) {
  expect(rendered.subject).toBeTruthy();
  expect(rendered.html).toContain("<");
  expect(rendered.text.length).toBeGreaterThan(0);
  for (const part of [rendered.subject, rendered.html, rendered.text]) {
    expect(part).not.toContain(emDash);
    expect(part).not.toContain(enDash);
    expect(part).not.toContain("&" + "mdash;");
    expect(part).not.toContain("&" + "ndash;");
  }
  expect(rendered.html).toContain(token);
  if (requireBasescan) expect(rendered.html).toContain("basescan.org/tx/");
}

describe("basescanTxUrl", () => {
  it("builds a basescan link", () => {
    expect(basescanTxUrl(TX)).toBe(`https://basescan.org/tx/${TX}`);
  });
});

describe.each([
  ["USDC", "1.50"],
  ["NVDAc", "0.00066406"],
])("transactional email renderers for %s", (token, amount) => {
  it("renders payment sent", () => {
    const r = renderPaymentSentEmail({ amount, token, recipient: "@alice", txHash: TX });
    expect(r.subject).toBe(`Sent ${amount} ${token} on Base`);
    expect(r.html).toContain("@alice");
    expectClean(r, token);
  });

  it("renders incoming claim", () => {
    const r = renderIncomingClaimEmail({
      amount,
      token,
      sender: "@bob",
      claimUrl: "https://fazer.pro/claim/xyz",
      expiresIn: "7 days",
    });
    expect(r.subject).toBe(`@bob sent you ${amount} ${token} on Fazer`);
    expect(r.html).toContain("https://fazer.pro/claim/xyz");
    expect(r.text).toContain("7 days");
    expectClean(r, token, false);
  });

  it("renders claim confirmed for both roles", () => {
    const sender = renderClaimConfirmedEmail({ role: "sender", amount, token, counterparty: "@alice", txHash: TX });
    expect(sender.subject).toBe(`Your ${amount} ${token} to @alice was claimed`);
    expectClean(sender, token);
    const recipient = renderClaimConfirmedEmail({ role: "recipient", amount, token, counterparty: "@bob", txHash: TX });
    expect(recipient.subject).toBe(`You claimed ${amount} ${token} on Base`);
    expectClean(recipient, token);
  });

  it("renders incoming deposit", () => {
    const r = renderIncomingDepositEmail({ amount, token, fromAddress: RECIPIENT_ADDR, txHash: TX });
    expect(r.subject).toBe(`Deposit received: +${amount} ${token} on Base`);
    expectClean(r, token);
  });

  it("renders refund executed", () => {
    const r = renderRefundExecutedEmail({ amount, token, recipient: "@alice", txHash: TX });
    expect(r.subject).toBe(`Refund completed: ${amount} ${token} returned`);
    expectClean(r, token);
  });
});

describe("sendFazerEmail", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    Reflect.deleteProperty(globalThis, "fetch");
  });

  it("no-ops gracefully without RESEND_API_KEY", async () => {
    vi.stubEnv("TRANSACTIONAL_EMAILS_ENABLED", "true");
    const original = process.env.RESEND_API_KEY;
    delete process.env.RESEND_API_KEY;
    try {
      const rendered = renderPaymentSentEmail({ amount: "1", token: "USDC", recipient: "@a", txHash: TX });
      const missingTo = await sendFazerEmail({ to: undefined, rendered });
      expect(missingTo.sent).toBe(false);
      const noKey = await sendFazerEmail({ to: "user@example.com", rendered });
      expect(noKey.sent).toBe(false);
    } finally {
      if (original) process.env.RESEND_API_KEY = original;
    }
  });

  it("never throws on network failure", async () => {
    vi.stubEnv("TRANSACTIONAL_EMAILS_ENABLED", "true");
    vi.stubEnv("RESEND_API_KEY", "test-key-not-real");
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      writable: true,
      value: vi.fn(async () => {
        throw new Error("network down");
      }),
    });
    const rendered = renderPaymentSentEmail({ amount: "1", token: "USDC", recipient: "@a", txHash: TX });
    const result = await sendFazerEmail({ to: "user@example.com", rendered });
    expect(result).toHaveProperty("sent");
    expect(result.sent).toBe(false);
  });
});

describe("TRANSACTIONAL_EMAILS_ENABLED gate", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    Reflect.deleteProperty(globalThis, "fetch");
  });

  const rendered = () => renderPaymentSentEmail({ amount: "1", token: "USDC", recipient: "@a", txHash: TX });

  it("is on only for an explicit true", () => {
    expect(transactionalEmailsEnabled({})).toBe(false);
    expect(transactionalEmailsEnabled({ TRANSACTIONAL_EMAILS_ENABLED: "" })).toBe(false);
    expect(transactionalEmailsEnabled({ TRANSACTIONAL_EMAILS_ENABLED: "false" })).toBe(false);
    expect(transactionalEmailsEnabled({ TRANSACTIONAL_EMAILS_ENABLED: "1" })).toBe(false);
    expect(transactionalEmailsEnabled({ TRANSACTIONAL_EMAILS_ENABLED: "yes" })).toBe(false);
    expect(transactionalEmailsEnabled({ TRANSACTIONAL_EMAILS_ENABLED: "true" })).toBe(true);
    expect(transactionalEmailsEnabled({ TRANSACTIONAL_EMAILS_ENABLED: "TRUE" })).toBe(true);
    expect(transactionalEmailsEnabled({ TRANSACTIONAL_EMAILS_ENABLED: " true " })).toBe(true);
  });

  it("sendFazerEmail returns sent:false without touching fetch while disabled", async () => {
    vi.stubEnv("TRANSACTIONAL_EMAILS_ENABLED", "false");
    vi.stubEnv("RESEND_API_KEY", "re_test_key");
    const fetchSpy = vi.fn();
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: fetchSpy });
    const res = await sendFazerEmail({ to: "user@example.com", rendered: rendered() });
    expect(res).toEqual({ sent: false });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("posts once to Resend when enabled and keyed", async () => {
    vi.stubEnv("TRANSACTIONAL_EMAILS_ENABLED", "true");
    vi.stubEnv("RESEND_API_KEY", "re_test_key");
    const fetchSpy = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()
      .mockResolvedValue(new Response("{}", { status: 200 }));
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: fetchSpy });
    const res = await sendFazerEmail({ to: "user@example.com", rendered: rendered() });
    expect(res).toEqual({ sent: true });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]?.[0]).toBe("https://api.resend.com/emails");
  });

  it("notifyUserEmail never reaches fetch while disabled", async () => {
    vi.stubEnv("TRANSACTIONAL_EMAILS_ENABLED", "false");
    vi.stubEnv("RESEND_API_KEY", "re_test_key");
    const fetchSpy = vi.fn();
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: fetchSpy });
    const db = {
      select: () => ({
        from: () => ({ where: () => ({ limit: async () => [{ email: "user@example.com" }] }) }),
      }),
    } as unknown as Database;
    notifyUserEmail(db, "user-1", rendered());
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("sign-in OTP and PIN mails stay independent of the flag", () => {
    // Source-guard: email-otp, payment-pin and two-step-alerts call Resend directly and must not be
    // gated on TRANSACTIONAL_EMAILS_ENABLED - login codes need the quota the flag protects.
    for (const file of ["email-otp.ts", "payment-pin.ts", "two-step-alerts.ts"]) {
      const source = readFileSync(join(__dirname, file), "utf8");
      expect(source, file).not.toContain("transactional-emails");
      expect(source, file).not.toContain("TRANSACTIONAL_EMAILS_ENABLED");
    }
  });
});
