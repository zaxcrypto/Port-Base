import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { profiles, sessions, users, verifications } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import { storePassword } from "./approval-password";
import { createAuth, type AuthEnv } from "./auth";
import { OTP_SEND_LIMIT } from "./email-otp";
import { requireSignInWith, requireUserWith } from "./session";

const ENV: AuthEnv = {
  BETTER_AUTH_SECRET: "test-secret-that-is-at-least-32-characters-long",
  BETTER_AUTH_URL: "http://localhost:3000",
  GOOGLE_CLIENT_ID: "test-client-id.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "test-client-secret",
  RESEND_API_KEY: "re_test_key",
};

/** Turns the Set-Cookie headers of a response into a Cookie request header. */
function cookieHeader(res: Headers): string {
  return res
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}

describeDb("email OTP sign-in", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  // What the plugin asked the mailer to send; the test mailer captures codes instead of calling Resend.
  let sent: { email: string; otp: string }[];
  let auth: ReturnType<typeof createAuth>;

  beforeAll(async () => {
    t = await freshDatabase();
    // Code under test still reaches the db() singleton in places (onboardingIncomplete et al);
    // point it at this scratch database exactly as production wiring does. Intentional divergence
    // from the fork: its tests omit this and fail against its own implementation.
    process.env.DATABASE_URL = t.url;
    process.env.BETTER_AUTH_SECRET = process.env.BETTER_AUTH_SECRET ?? "test-secret-test-secret-test-secret";
    process.env.BETTER_AUTH_URL = process.env.BETTER_AUTH_URL ?? "http://localhost:3000";
    process.env.GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID ?? "test-google-client-id";
    process.env.GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET ?? "test-google-client-secret";
    sent = [];
    auth = createAuth({
      db: t.db,
      env: ENV,
      testOnlyDeliverOtp: async (_env, d) => {
        sent.push(d);
      },
    });
  });
  afterAll(async () => {
    await t?.drop();
  });

  /** Asks for a sign-in code; returns what was mailed, or undefined when the sender skipped it. */
  async function sendCode(email: string) {
    const before = sent.length;
    await auth.api.sendVerificationOTP({ body: { email, type: "sign-in" } });
    return sent.slice(before).at(-1);
  }

  it("creates a verified account and a real fresh session for a new email", async () => {
    const mailed = await sendCode("new@example.com");
    expect(mailed?.otp).toMatch(/^\d{6}$/);
    const res = await auth.api.signInEmailOTP({ body: { email: "new@example.com", otp: mailed!.otp }, returnHeaders: true });
    expect(res.response.user.email).toBe("new@example.com");
    expect(res.response.user.emailVerified).toBe(true);
    expect(res.response.token).toBeTruthy();

    // requireUserWith refuses accounts mid-onboarding, so finish setup exactly as the real flow does.
    await storePassword(t.db, { userId: res.response.user.id, password: "correct horse battery staple" });
    await t.db.insert(profiles).values({ userId: res.response.user.id, username: "newuser", displayName: "newuser" });
    const headers = new Headers({ cookie: cookieHeader(res.headers) });
    const user = await requireUserWith(auth, headers);
    expect(user).toMatchObject({ id: res.response.user.id, email: "new@example.com" });

    // An OTP session counts as a fresh sign-in (never viaTelegram), so a first password may be set.
    const [sess] = await t.db.select().from(sessions).where(eq(sessions.userId, res.response.user.id));
    expect(sess.viaTelegram).toBe(false);
    const signIn = await requireSignInWith(auth, headers);
    expect(signIn).not.toBeInstanceOf(Response);
    if (!(signIn instanceof Response)) expect(signIn.signedInAt.getTime()).toBeGreaterThan(Date.now() - 60_000);
  });

  it("signs an existing verified user, the shape a Google sign-in leaves, into the same account", async () => {
    const id = `google-user-${Date.now()}`;
    await t.db.insert(users).values({ id, name: "Googler", email: "googler@example.com", emailVerified: true });

    const mailed = await sendCode("googler@example.com");
    const res = await auth.api.signInEmailOTP({ body: { email: "googler@example.com", otp: mailed!.otp } });
    expect(res.user.id).toBe(id);
    expect(res.user.emailVerified).toBe(true);
  });

  it("promotes an unverified account once the mailbox is proven", async () => {
    const id = `unproven-${Date.now()}`;
    await t.db.insert(users).values({ id, name: "", email: "unproven@example.com", emailVerified: false });

    const mailed = await sendCode("unproven@example.com");
    const res = await auth.api.signInEmailOTP({ body: { email: "unproven@example.com", otp: mailed!.otp } });
    expect(res.user.id).toBe(id);
    const [u] = await t.db.select().from(users).where(eq(users.id, id));
    expect(u.emailVerified).toBe(true);
  });

  it("lowercases the address, so mixed-case requests use the same code and account", async () => {
    const mailed = await sendCode("Case@Example.com");
    // The sender normalizes too: what was mailed went to the lowercase address.
    expect(mailed?.email).toBe("case@example.com");
    const [row] = await t.db.select().from(verifications).where(eq(verifications.identifier, "sign-in-otp-case@example.com"));
    expect(row).toBeTruthy();
    const res = await auth.api.signInEmailOTP({ body: { email: "CASE@EXAMPLE.COM", otp: mailed!.otp } });
    expect(res.user.email).toBe("case@example.com");
  });

  it("stores the code hashed with an attempt counter, never in plaintext", async () => {
    const emailed = "hashed@example.com";
    const mailed = await sendCode(emailed);
    const [row] = await t.db.select().from(verifications).where(eq(verifications.identifier, `sign-in-otp-${emailed}`));
    expect(row).toBeTruthy();
    expect(row.value).not.toContain(mailed!.otp);
    expect(row.value).toMatch(/:0$/);
  });

  it("lets a code sign in once only", async () => {
    const email = "once@example.com";
    const mailed = await sendCode(email);
    await auth.api.signInEmailOTP({ body: { email, otp: mailed!.otp } });
    await expect(auth.api.signInEmailOTP({ body: { email, otp: mailed!.otp } })).rejects.toThrow(/Invalid OTP/i);
  });

  it("rejects an expired code", async () => {
    const email = "expired@example.com";
    await t.db.insert(verifications).values({
      id: "otp-expired-1",
      identifier: `sign-in-otp-${email}`,
      value: "deadbeef:0",
      expiresAt: new Date(Date.now() - 1000),
    });
    await expect(auth.api.signInEmailOTP({ body: { email, otp: "123456" } })).rejects.toThrow(/OTP expired/i);
  });

  it("rejects a wrong code, then locks the code out after five wrong tries", async () => {
    const email = "attempts@example.com";
    const mailed = await sendCode(email);
    const wrong = mailed!.otp === "999999" ? "888888" : "999999";
    for (let i = 0; i < 5; i++) {
      await expect(auth.api.signInEmailOTP({ body: { email, otp: wrong } })).rejects.toThrow(/Invalid OTP/i);
    }
    // The attempt budget is spent before the code is even checked, so the right code no longer works.
    await expect(auth.api.signInEmailOTP({ body: { email, otp: mailed!.otp } })).rejects.toThrow(/Too many attempts/i);
  });

  it("mails nothing for non-sign-in types, even to a real user", async () => {
    const email = "typed@example.com";
    const mailed = await sendCode(email);
    await auth.api.signInEmailOTP({ body: { email, otp: mailed!.otp } });
    const before = sent.length;
    await auth.api.sendVerificationOTP({ body: { email, type: "forget-password" } });
    await auth.api.sendVerificationOTP({ body: { email, type: "email-verification" } });
    expect(sent.length).toBe(before);
  });

  it("mails at most five codes per mailbox in the window, whatever the source IP", async () => {
    const email = "limited@example.com";
    const before = sent.length;
    for (let i = 0; i < OTP_SEND_LIMIT + 2; i++) {
      await auth.api.sendVerificationOTP({ body: { email, type: "sign-in" } });
    }
    expect(sent.length - before).toBe(OTP_SEND_LIMIT);
  });

  /** The send endpoint over HTTP, where Better Auth's per-IP limiter runs. */
  const sendOverHttp = (authInstance: ReturnType<typeof createAuth>, ip: string) =>
    authInstance.handler(
      new Request(`${ENV.BETTER_AUTH_URL}/api/auth/email-otp/send-verification-otp`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: ENV.BETTER_AUTH_URL, "x-real-ip": ip },
        body: JSON.stringify({ email: "iplimit@example.com", type: "sign-in" }),
      }),
    );

  it("rate limits code requests at five per minute per IP", async () => {
    const ip = "203.0.113.77";
    for (let i = 0; i < 5; i++) expect((await sendOverHttp(auth, ip)).status).toBe(200);
    expect((await sendOverHttp(auth, ip)).status).toBe(429);
    // A different caller isn't caught in the same bucket.
    expect((await sendOverHttp(auth, "203.0.113.78")).status).toBe(200);
  });

  it("answers 503 for the send endpoint when the mailer isn't configured", async () => {
    const noMailer = createAuth({ db: t.db, env: { ...ENV, RESEND_API_KEY: undefined } });
    const res = await sendOverHttp(noMailer, "203.0.113.99");
    expect(res.status).toBe(503);
  });
});
