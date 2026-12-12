import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { passkeys, profiles, sessions } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import { storePassword } from "./approval-password";
import { grantPasskeyChange, hasGrant } from "./approvals";
import { createAuth, type AuthEnv } from "./auth";
import { requireUserWith } from "./session";
import type { StepUpRp } from "./step-up";

const RP: StepUpRp = { rpId: "localhost", origin: "http://localhost:3000" };

const ENV: AuthEnv = {
  BETTER_AUTH_SECRET: "test-secret-that-is-at-least-32-characters-long",
  BETTER_AUTH_URL: "http://localhost:3000",
  GOOGLE_CLIENT_ID: "test-client-id.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "test-client-secret",
};

/** Turns the Set-Cookie headers of a response into a Cookie request header. */
function cookieHeader(res: Headers): string {
  return res
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}

describeDb("auth", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  // Production config, plus email sign-up only in tests so a real session cookie can be minted without Google.
  let auth: ReturnType<typeof createAuth>;
  let prodAuth: ReturnType<typeof createAuth>;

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
    auth = createAuth({ db: t.db, env: ENV, testOnlyEmailSignUp: true });
    prodAuth = createAuth({ db: t.db, env: ENV });
  });
  afterAll(async () => {
    await t?.drop();
  });

  async function signedIn(email: string) {
    const res = await auth.api.signUpEmail({
      body: { email, password: "correct horse battery staple", name: "Tester" },
      returnHeaders: true,
    });
    const userId = res.response.user.id;
    // requireUserWith refuses accounts whose onboarding is incomplete (no payment password or no
    // claimed profile) - production sessions it answers for always have both. Intentional divergence
    // from the fork: its fixture signs up a bare account its own session gate then rejects.
    await storePassword(t.db, { userId, password: "correct horse battery staple" });
    const username = email.split("@")[0].replace(/[^a-z0-9]/g, "").slice(0, 20) || "tester";
    await t.db.insert(profiles).values({ userId, username, displayName: username });
    return { userId, headers: new Headers({ cookie: cookieHeader(res.headers) }) };
  }

  it("returns 401 without a session", async () => {
    const result = await requireUserWith(auth, new Headers());
    expect(result).toBeInstanceOf(Response);
    const res = result as Response;
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: { code: "UNAUTHORIZED", message: "Sign in to continue" } });
  });

  it("returns the user for a valid session cookie", async () => {
    const { userId, headers } = await signedIn("valid@example.com");
    const result = await requireUserWith(auth, headers);
    expect(result).not.toBeInstanceOf(Response);
    expect(result).toMatchObject({ id: userId, email: "valid@example.com" });
  });

  it("rejects a tampered session cookie", async () => {
    const { headers } = await signedIn("tampered@example.com");
    const tampered = headers.get("cookie")!.replace(/session_token=([^;.]+)/, "session_token=$1x");
    const result = await requireUserWith(auth, new Headers({ cookie: tampered }));
    expect((result as Response).status).toBe(401);
  });

  it("rejects an expired session", async () => {
    const { userId, headers } = await signedIn("expired@example.com");
    await t.db.update(sessions).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(sessions.userId, userId));
    const result = await requireUserWith(auth, headers);
    expect((result as Response).status).toBe(401);
  });

  it("rejects a session signed with a different secret", async () => {
    const { headers } = await signedIn("othersecret@example.com");
    const other = createAuth({ db: t.db, env: { ...ENV, BETTER_AUTH_SECRET: "a-completely-different-secret-of-32-chars" } });
    expect((await requireUserWith(other, headers)).constructor).toBe(Response);
  });

  it("does not allow email and password sign-up in the real config", async () => {
    await expect(
      prodAuth.api.signUpEmail({ body: { email: "nope@example.com", password: "correct horse battery staple", name: "x" } }),
    ).rejects.toThrow();
  });

  it("sends Google sign-in to Google with our client ID, a state and PKCE", async () => {
    const res = await prodAuth.api.signInSocial({ body: { provider: "google", callbackURL: "/wallet" } });
    const url = new URL(res.url!);
    expect(url.origin).toBe("https://accounts.google.com");
    expect(url.searchParams.get("client_id")).toBe(ENV.GOOGLE_CLIENT_ID);
    expect(url.searchParams.get("redirect_uri")).toBe("http://localhost:3000/api/auth/callback/google");
    expect(url.searchParams.get("state")).toBeTruthy();
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("scope")?.split(" ").sort()).toEqual(["email", "openid", "profile"]);
  });

  // The browser reaches sign-in through the HTTP handler, which is where origin checks run.
  const signInRequest = (callbackURL: string, origin = ENV.BETTER_AUTH_URL) =>
    prodAuth.handler(
      new Request(`${ENV.BETTER_AUTH_URL}/api/auth/sign-in/social`, {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify({ provider: "google", callbackURL }),
      }),
    );

  it("starts Google sign-in over HTTP for a same-site callback", async () => {
    const res = await signInRequest("/wallet");
    expect(res.status).toBe(200);
    expect(new URL(((await res.json()) as { url: string }).url).origin).toBe("https://accounts.google.com");
  });

  it("refuses a callback URL on another site, so sign-in cannot be used as an open redirect", async () => {
    const res = await signInRequest("https://evil.example/steal");
    expect(res.status).toBe(403);
  });

  it("refuses a cross-site request that carries the user's session cookie (CSRF)", async () => {
    const { headers } = await signedIn("csrf@example.com");
    const crossSite = await prodAuth.handler(
      new Request(`${ENV.BETTER_AUTH_URL}/api/auth/sign-out`, {
        method: "POST",
        headers: { cookie: headers.get("cookie")!, origin: "https://evil.example" },
      }),
    );
    expect(crossSite.status).toBe(403);

    const sameSite = await prodAuth.handler(
      new Request(`${ENV.BETTER_AUTH_URL}/api/auth/sign-out`, {
        method: "POST",
        headers: { cookie: headers.get("cookie")!, origin: ENV.BETTER_AUTH_URL },
      }),
    );
    expect(sameSite.status).toBe(200);
  });

  it("sets the session cookie SameSite=None and Secure, for the wallet framed on X, and nothing else", async () => {
    const res = await auth.api.signUpEmail({
      body: { email: "framed@example.com", password: "correct horse battery staple", name: "Tester" },
      returnHeaders: true,
    });
    const cookies = res.headers.getSetCookie();
    const session = cookies.find((c) => c.startsWith("better-auth.session_token="));
    expect(session).toMatch(/; SameSite=None/i);
    expect(session).toMatch(/; Secure/i);
    expect(session).toMatch(/; HttpOnly/i);
    for (const other of cookies.filter((c) => c !== session)) expect(other).toMatch(/; SameSite=Lax/i);
  });

  it("lets a signed-in user start registering a passkey for this site once their password approves it, and nobody else", async () => {
    const { userId, headers } = await signedIn("passkey@example.com");
    await expect(prodAuth.api.generatePasskeyRegistrationOptions({ headers })).rejects.toThrow(/Approve this change/);

    await storePassword(t.db, { userId, password: "a long enough phrase" });
    expect(await grantPasskeyChange(t.db, { userId, approval: { password: "a long enough phrase" }, rp: RP })).toMatchObject({ ok: true });
    const options = await prodAuth.api.generatePasskeyRegistrationOptions({ headers });
    expect(options.rp).toMatchObject({ id: "localhost", name: "Fazer" });
    expect(options.challenge).toBeTruthy();
    expect(options.authenticatorSelection?.userVerification).toBe("required");
    // Starting doesn't use the grant up, so a cancelled passkey prompt can be tried again.
    expect(await hasGrant(t.db, userId)).toBe(true);
    await expect(prodAuth.api.generatePasskeyRegistrationOptions({ headers: new Headers() })).rejects.toThrow();
  });

  it("removes a passkey only with a grant, which removing uses up", async () => {
    const { userId, headers } = await signedIn("remove-passkey@example.com");
    const id = randomUUID();
    await t.db.insert(passkeys).values({ id, userId, credentialID: randomUUID(), publicKey: "AQ==", counter: 0, deviceType: "singleDevice", backedUp: false });
    await expect(prodAuth.api.deletePasskey({ headers, body: { id } })).rejects.toThrow(/Approve this change/);

    await storePassword(t.db, { userId, password: "a long enough phrase" });
    await grantPasskeyChange(t.db, { userId, approval: { password: "a long enough phrase" }, rp: RP });
    await prodAuth.api.deletePasskey({ headers, body: { id } });
    expect(await t.db.select().from(passkeys).where(eq(passkeys.userId, userId))).toHaveLength(0);
    expect(await hasGrant(t.db, userId)).toBe(false);
  });
});
