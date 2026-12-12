import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { sessions, users } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import { startReset, storePassword } from "./approval-password";
import { setPassword } from "./approvals";
import { createAuth, type AuthEnv } from "./auth";
import { mintSessionCookieWith, requireSignInWith } from "./session";
import { bindHandoff, consumeHandoff, createHandoff, handoffUsable, readHandoff, TMA_HANDOFF_TOKEN_PATTERN } from "./tma-handoffs";

const HTTPS_ENV: AuthEnv = {
  BETTER_AUTH_SECRET: "test-secret-that-is-at-least-32-characters-long",
  BETTER_AUTH_URL: "https://million-d.vercel.app",
  GOOGLE_CLIENT_ID: "test-client-id.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "test-client-secret",
};

const LOCAL_ENV: AuthEnv = { ...HTTPS_ENV, BETTER_AUTH_URL: "http://localhost:3000" };

const RP = { rpId: "localhost", origin: "http://localhost:3000" };

/** The Telegram user whose init data started each handoff, and someone else. */
const TG = "1087968824";
const OTHER_TG = "5550001234";

/** The `name=value` pair of a Set-Cookie header, as a Cookie request header. */
const cookieOf = (setCookie: string) => new Headers({ cookie: setCookie.split(";")[0] });

describeDb("tma handoffs", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;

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
  });
  afterAll(async () => {
    await t?.drop();
  });

  async function newUser(email: string): Promise<string> {
    const id = randomUUID();
    await t.db.insert(users).values({ id, name: "Mini App User", email });
    return id;
  }

  it("runs the lifecycle: create → bound by the finished sign-in, minting a code → code exchanged once", async () => {
    const token = await createHandoff(t.db, TG);
    expect(token).toMatch(TMA_HANDOFF_TOKEN_PATTERN);
    const row = await readHandoff(t.db, token);
    expect(row?.userId).toBeNull();
    expect(row?.exchangeCodeHash).toBeNull();
    expect(row && handoffUsable(row)).toBe(true);

    const userId = await newUser("handoff@example.com");
    const code = await bindHandoff(t.db, token, userId);
    expect(code).toMatch(TMA_HANDOFF_TOKEN_PATTERN);
    expect(code).not.toBe(token);
    // Only the code's hash is stored, never the code itself.
    const bound = await readHandoff(t.db, token);
    expect(bound?.exchangeCodeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(bound?.exchangeCodeHash).not.toBe(code);

    expect(await consumeHandoff(t.db, code!, TG)).toEqual({ ok: true, userId });
    expect(await consumeHandoff(t.db, code!, TG)).toEqual({ ok: false, reason: "used" });
    // Once used, it can't be bound again either.
    expect(await bindHandoff(t.db, token, userId)).toBeNull();
  });

  it("never accepts the handoff token itself at /exchange, before or after binding", async () => {
    const token = await createHandoff(t.db, TG);
    expect(await consumeHandoff(t.db, token, TG)).toEqual({ ok: false, reason: "unknown" });
    await bindHandoff(t.db, token, await newUser("token-only@example.com"));
    expect(await consumeHandoff(t.db, token, TG)).toEqual({ ok: false, reason: "unknown" });
    expect((await readHandoff(t.db, token))?.usedAt).toBeNull();
  });

  it("gives an attacker who made the handoff and phished the victim nothing usable", async () => {
    // Attacker makes a handoff and sends the victim /api/auth/tma/google?t=<token>.
    const token = await createHandoff(t.db, TG);
    const victim = await newUser("victim@example.com");
    const attacker = await newUser("attacker@example.com");

    // The victim finishes Google sign-in; /complete binds and sends the code only to the victim's browser.
    const victimCode = await bindHandoff(t.db, token, victim);
    expect(victimCode).not.toBeNull();

    // Polling /exchange with the token gets nothing, and the attacker can't rebind it to mint a code.
    expect(await consumeHandoff(t.db, token, TG)).toEqual({ ok: false, reason: "unknown" });
    expect(await bindHandoff(t.db, token, attacker)).toBeNull();
    expect((await readHandoff(t.db, token))?.userId).toBe(victim);

    // The victim's own code still works, and only for the victim.
    expect(await consumeHandoff(t.db, victimCode!, TG)).toEqual({ ok: true, userId: victim });
  });

  it("exchanges a code only for the Telegram user who started the handoff (no login CSRF)", async () => {
    const token = await createHandoff(t.db, TG);
    expect((await readHandoff(t.db, token))?.telegramUserId).toBe(TG);
    const attacker = await newUser("csrf-attacker@example.com");
    const code = await bindHandoff(t.db, token, attacker);

    // The attacker sends their finished code to a victim, whose mini app proves a different Telegram user.
    expect(await consumeHandoff(t.db, code!, OTHER_TG)).toEqual({ ok: false, reason: "wrong_telegram_user" });
    // Refused without being used up: the right Telegram user can still exchange it.
    expect((await readHandoff(t.db, token))?.usedAt).toBeNull();
    expect(await consumeHandoff(t.db, code!, TG)).toEqual({ ok: true, userId: attacker });
  });

  it("invalidates the previous code when /complete is retried", async () => {
    const token = await createHandoff(t.db, TG);
    const userId = await newUser("retry@example.com");
    const first = await bindHandoff(t.db, token, userId);
    const second = await bindHandoff(t.db, token, userId);
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(second).not.toBe(first);

    expect(await consumeHandoff(t.db, first!, TG)).toEqual({ ok: false, reason: "unknown" });
    expect(await consumeHandoff(t.db, second!, TG)).toEqual({ ok: true, userId });
  });

  it("rejects unknown, malformed and expired handoffs and codes", async () => {
    expect(await consumeHandoff(t.db, "not-a-code", TG)).toEqual({ ok: false, reason: "unknown" });
    expect(await consumeHandoff(t.db, "a".repeat(43), TG)).toEqual({ ok: false, reason: "unknown" });

    // A handoff that expired before anyone finished signing in can't be bound.
    const stale = await createHandoff(t.db, TG, new Date(Date.now() - 11 * 60 * 1000));
    const staleRow = await readHandoff(t.db, stale);
    expect(staleRow && handoffUsable(staleRow)).toBe(false);
    expect(await bindHandoff(t.db, stale, await newUser("late@example.com"))).toBeNull();

    // A code bound in time but brought back after the handoff expired is refused.
    const token = await createHandoff(t.db, TG);
    const code = await bindHandoff(t.db, token, await newUser("slow@example.com"));
    expect(await consumeHandoff(t.db, code!, TG, new Date(Date.now() + 11 * 60 * 1000))).toEqual({ ok: false, reason: "expired" });
  });

  it("mints a __Secure- session cookie on https that getSession accepts", async () => {
    const a = createAuth({ db: t.db, env: HTTPS_ENV });
    const userId = await newUser("cookie@example.com");
    const header = await mintSessionCookieWith(a, HTTPS_ENV, userId);

    expect(header.split(";")[0].startsWith("__Secure-better-auth.session_token=")).toBe(true);
    expect(header).toMatch(/Path=\//);
    expect(header).toMatch(/HttpOnly/);
    expect(header).toMatch(/SameSite=None/);
    expect(header).toMatch(/Secure/);
    expect(header).toMatch(/Max-Age=604800/);

    // The whole proof: Better Auth reads the minted cookie back as that user's session.
    const session = await a.api.getSession({ headers: cookieOf(header) });
    expect(session?.user.id).toBe(userId);
    expect(session?.session.viaTelegram).toBe(false);
  });

  it("uses the plain cookie name on http localhost and rejects a cookie signed elsewhere", async () => {
    const a = createAuth({ db: t.db, env: LOCAL_ENV });
    const userId = await newUser("local@example.com");
    const header = await mintSessionCookieWith(a, LOCAL_ENV, userId);
    expect(header.split(";")[0].startsWith("better-auth.session_token=")).toBe(true);
    expect(await a.api.getSession({ headers: cookieOf(header) })).not.toBeNull();

    const other = createAuth({ db: t.db, env: { ...LOCAL_ENV, BETTER_AUTH_SECRET: "a-completely-different-secret-of-32-chars" } });
    expect(await other.api.getSession({ headers: cookieOf(header) })).toBeNull();
  });

  it("never treats an initData session as a fresh sign-in: no password reset, no first password", async () => {
    const a = createAuth({ db: t.db, env: LOCAL_ENV });
    const userId = await newUser("via-telegram@example.com");
    const header = await mintSessionCookieWith(a, LOCAL_ENV, userId, { viaTelegram: true });

    const [row] = await t.db.select({ viaTelegram: sessions.viaTelegram }).from(sessions).where(eq(sessions.userId, userId));
    expect(row?.viaTelegram).toBe(true);
    const session = await a.api.getSession({ headers: cookieOf(header) });
    expect(session?.session.viaTelegram).toBe(true);

    const signedIn = await requireSignInWith(a, cookieOf(header));
    if (signedIn instanceof Response) throw new Error("expected a session");
    expect(signedIn.user.id).toBe(userId);
    expect(signedIn.signedInAt.getTime()).toBe(0);

    // No password yet: a first password needs a fresh Google sign-in, which this isn't.
    expect(
      await setPassword(t.db, { userId, password: "a long enough phrase", approval: {}, signedInAt: signedIn.signedInAt, rp: RP }),
    ).toEqual({ ok: false, reason: "fresh_sign_in_required" });

    await storePassword(t.db, { userId, password: "a long enough phrase" });
    expect(await startReset(t.db, { userId, signedInAt: signedIn.signedInAt })).toEqual({ ok: false, reason: "fresh_sign_in_required" });
  });

  it("treats a handoff-exchanged (Google) session as fresh, and leaves normal sign-ins unaffected", async () => {
    const a = createAuth({ db: t.db, env: LOCAL_ENV, testOnlyEmailSignUp: true });
    const userId = await newUser("google-handoff@example.com");
    const header = await mintSessionCookieWith(a, LOCAL_ENV, userId);

    const signedIn = await requireSignInWith(a, cookieOf(header));
    if (signedIn instanceof Response) throw new Error("expected a session");
    expect(Date.now() - signedIn.signedInAt.getTime()).toBeLessThan(60_000);
    await storePassword(t.db, { userId, password: "a long enough phrase" });
    expect(await startReset(t.db, { userId, signedInAt: signedIn.signedInAt })).toMatchObject({ ok: true });

    // A session Better Auth makes itself (sign-up) gets the column's default and stays fresh.
    const res = await a.api.signUpEmail({
      body: { email: "normal@example.com", password: "correct horse battery staple", name: "Tester" },
      returnHeaders: true,
    });
    const normal = cookieOf(res.headers.getSetCookie().find((c) => c.startsWith("better-auth.session_token="))!);
    expect((await a.api.getSession({ headers: normal }))?.session.viaTelegram).toBe(false);
    const normalSignIn = await requireSignInWith(a, normal);
    if (normalSignIn instanceof Response) throw new Error("expected a session");
    expect(normalSignIn.signedInAt.getTime()).toBeGreaterThan(0);
  });
});
