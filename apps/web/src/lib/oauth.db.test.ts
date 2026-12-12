import { createHash, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { identities, users, xOauthFlows } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import { claimSession } from "./claim-sessions";
import { linkedIdentity, unlinkIdentity } from "./identities";
import {
  consumeOAuthFlow,
  finishOAuthClaim,
  finishOAuthLink,
  OAUTH_FLOW_TTL_MS,
  oauthPurposeFromState,
  pkceChallenge,
  startOAuthFlow,
  type OAuthIdentity,
  type OAuthProvider,
} from "./oauth";
import type { Platform } from "./platforms";
import { xOAuthProvider, type XEnv } from "./x";

const ENV: XEnv = { X_CLIENT_ID: "cid", X_CLIENT_SECRET: "csecret", X_REDIRECT_URI: "http://localhost:3000/api/x/callback" };

/** X's real consent-screen URL, with the code exchange answered by the test: as this account, or by failing. */
function provider(answer: OAuthIdentity | "fail" = { id: "4242", username: "alice" }) {
  const exchange = vi.fn<OAuthProvider["exchange"]>(async () => {
    if (answer === "fail") throw new Error("token exchange failed");
    return answer;
  });
  return { authorizeUrl: xOAuthProvider(ENV).authorizeUrl, exchange } satisfies OAuthProvider;
}

describeDb("signing in with OAuth", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    t = await freshDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });

  async function user() {
    const id = randomUUID();
    await t.db.insert(users).values({ id, name: "Test", email: `${id}@example.com` });
    return id;
  }

  /** Starts a sign-in and returns what the browser brings back to the callback. */
  async function started(p: { purpose: "link" | "claim"; userId?: string; platform?: Platform; returnPath?: string; now?: Date }) {
    const { flowToken, authorizeUrl } = await startOAuthFlow(t.db, {
      platform: p.platform ?? "x",
      provider: provider(),
      purpose: p.purpose,
      userId: p.userId,
      returnPath: p.returnPath ?? (p.purpose === "claim" ? "/claim" : undefined),
      now: p.now,
    });
    return { flowToken, state: new URL(authorizeUrl).searchParams.get("state")!, authorizeUrl };
  }

  /** The callback for a link: use the sign-in up, then the link checks. */
  async function link(p: {
    flowToken: string | undefined;
    state: string | null;
    sessionUserId: string | undefined;
    answer?: OAuthIdentity | "fail";
    error?: string;
    platform?: Platform;
    now?: Date;
  }) {
    const consumed = await consumeOAuthFlow(t.db, { platform: p.platform ?? "x", flowToken: p.flowToken, state: p.state, purpose: "link", now: p.now ?? new Date() });
    if (!consumed.ok) return consumed;
    return finishOAuthLink(t.db, consumed.flow, { code: "c", error: p.error, sessionUserId: p.sessionUserId, provider: provider(p.answer) });
  }

  /** The callback for a claim. */
  async function claim(p: { flowToken: string | undefined; state: string | null; answer?: OAuthIdentity | "fail"; error?: string; now?: Date }) {
    const now = p.now ?? new Date();
    const consumed = await consumeOAuthFlow(t.db, { platform: "x", flowToken: p.flowToken, state: p.state, purpose: "claim", now });
    if (!consumed.ok) return consumed;
    return finishOAuthClaim(t.db, consumed.flow, { code: "c", error: p.error, provider: provider(p.answer), now });
  }

  describe("to link", () => {
    it("starts with X's consent screen: state and an S256 challenge, stored with only a hash of the cookie", async () => {
      const userId = await user();
      const { flowToken, state, authorizeUrl } = await started({ purpose: "link", userId });
      const url = new URL(authorizeUrl);
      expect(url.origin + url.pathname).toBe("https://x.com/i/oauth2/authorize");
      expect(url.searchParams.get("client_id")).toBe("cid");
      expect(url.searchParams.get("redirect_uri")).toBe(ENV.X_REDIRECT_URI);

      const [flow] = await t.db.select().from(xOauthFlows).where(eq(xOauthFlows.userId, userId));
      expect(flow).toMatchObject({ platform: "x", purpose: "link", state, returnPath: null });
      expect(flow.cookieHash).toBe(createHash("sha256").update(flowToken).digest("hex"));
      expect(url.searchParams.get("code_challenge")).toBe(pkceChallenge(flow.codeVerifier));
      expect(flow.expiresAt.getTime() - flow.createdAt.getTime()).toBeLessThanOrEqual(OAUTH_FLOW_TTL_MS + 1000);
    });

    it("links the account when cookie, state and Google user all match, and uses the sign-in up", async () => {
      const userId = await user();
      const s = await started({ purpose: "link", userId });
      expect(await link({ ...s, sessionUserId: userId, answer: { id: "1001", username: "linked_ok" } })).toEqual({
        ok: true,
        account: { accountId: "1001", username: "linked_ok" },
      });
      expect(await linkedIdentity(t.db, userId, "x")).toEqual({ accountId: "1001", username: "linked_ok" });
      expect(await link({ ...s, sessionUserId: userId })).toEqual({ ok: false, reason: "already_used" });
    });

    it("refuses another browser, a forged state, an expired sign-in, and a different or missing Fazer user", async () => {
      const owner = await user();
      const other = await user();
      const now = new Date("2026-10-21T10:00:00.000Z");

      expect(await link({ flowToken: undefined, state: "l.x", sessionUserId: owner })).toEqual({ ok: false, reason: "no_flow" });
      const forged = await started({ purpose: "link", userId: owner });
      expect(await link({ ...forged, state: "l.forged", sessionUserId: owner })).toEqual({ ok: false, reason: "state_mismatch" });
      expect(await link({ ...forged, sessionUserId: owner })).toEqual({ ok: false, reason: "already_used" });
      const late = await started({ purpose: "link", userId: owner, now });
      expect(await link({ ...late, sessionUserId: owner, now: new Date(now.getTime() + OAUTH_FLOW_TTL_MS + 1) })).toEqual({
        ok: false,
        reason: "expired",
      });
      for (const sessionUserId of [other, undefined]) {
        const s = await started({ purpose: "link", userId: owner });
        expect(await link({ ...s, sessionUserId })).toEqual({ ok: false, reason: "wrong_user" });
      }
      expect(await linkedIdentity(t.db, owner, "x")).toBeNull();
    });

    it("reports a cancel on the platform, and the platform not confirming the account", async () => {
      const userId = await user();
      const a = await started({ purpose: "link", userId });
      expect(await link({ ...a, sessionUserId: userId, error: "access_denied" })).toEqual({ ok: false, reason: "cancelled" });
      const b = await started({ purpose: "link", userId });
      expect(await link({ ...b, sessionUserId: userId, answer: "fail" })).toEqual({ ok: false, reason: "provider_failed" });
    });

    it("refuses an account linked to someone else, and a second account until the first is unlinked", async () => {
      const [first, second] = [await user(), await user()];
      await link({ ...(await started({ purpose: "link", userId: first })), sessionUserId: first, answer: { id: "3001", username: "first" } });
      const taken = await link({ ...(await started({ purpose: "link", userId: second })), sessionUserId: second, answer: { id: "3001", username: "first" } });
      expect(taken).toEqual({ ok: false, reason: "linked_elsewhere" });
      const another = await link({ ...(await started({ purpose: "link", userId: first })), sessionUserId: first, answer: { id: "3002", username: "other" } });
      expect(another).toEqual({ ok: false, reason: "already_linked" });

      // The same account again refreshes its name; once unlinked, someone else may link it.
      await link({ ...(await started({ purpose: "link", userId: first })), sessionUserId: first, answer: { id: "3001", username: "renamed" } });
      expect(await linkedIdentity(t.db, first, "x")).toEqual({ accountId: "3001", username: "renamed" });
      expect(await unlinkIdentity(t.db, first, "x")).toBe(true);
      expect(await link({ ...(await started({ purpose: "link", userId: second })), sessionUserId: second, answer: { id: "3001", username: "renamed" } })).toMatchObject({ ok: true });
    });

    it("records when the account was created", async () => {
      const userId = await user();
      const created = new Date("2014-02-03T00:00:00.000Z");
      await link({ ...(await started({ purpose: "link", userId })), sessionUserId: userId, answer: { id: "6001", username: "dated", accountCreatedAt: created } });
      const [row] = await t.db.select().from(identities).where(eq(identities.userId, userId));
      expect(row).toMatchObject({ platform: "x", accountId: "6001", accountCreatedAt: created });
    });
  });

  describe("to claim", () => {
    it("needs no Fazer account, returns only to the claim pages, and opens a claim session for the account", async () => {
      const returnPath = `/claim/${"a".repeat(43)}`;
      for (const bad of ["https://evil.example", "/wallet", "/claim/short", "//evil.example"]) {
        await expect(startOAuthFlow(t.db, { platform: "x", provider: provider(), purpose: "claim", returnPath: bad })).rejects.toThrow();
      }
      const s = await started({ purpose: "claim", returnPath });
      const created = new Date("2012-01-01T00:00:00.000Z");
      const done = await claim({ ...s, answer: { id: "7001", username: "claimer", accountCreatedAt: created } });
      expect(done).toMatchObject({ ok: true, returnPath, account: { accountId: "7001", username: "claimer" } });
      if (!done.ok) return;
      expect(await claimSession(t.db, done.sessionToken)).toEqual({ platform: "x", accountId: "7001", username: "claimer", accountCreatedAt: created });
    });

    it("refuses what a link refuses: another browser, a forged state, a replay, a cancel, the platform failing", async () => {
      expect(await claim({ flowToken: undefined, state: "c.x" })).toEqual({ ok: false, reason: "no_flow" });
      const s = await started({ purpose: "claim" });
      expect(await claim({ ...s, state: "c.forged" })).toEqual({ ok: false, reason: "state_mismatch" });
      expect(await claim(s)).toEqual({ ok: false, reason: "already_used" });
      expect(await claim({ ...(await started({ purpose: "claim" })), error: "access_denied" })).toEqual({ ok: false, reason: "cancelled" });
      expect(await claim({ ...(await started({ purpose: "claim" })), answer: "fail" })).toEqual({ ok: false, reason: "provider_failed" });
    });
  });

  it("never lets a link finish a claim, a claim finish a link, or one platform's callback finish another's", async () => {
    const userId = await user();
    const linkFlow = await started({ purpose: "link", userId });
    expect(await claim(linkFlow)).toEqual({ ok: false, reason: "no_flow" });
    const claimFlow = await started({ purpose: "claim" });
    expect(await link({ ...claimFlow, sessionUserId: userId })).toEqual({ ok: false, reason: "no_flow" });
    expect(await link({ ...linkFlow, sessionUserId: userId, platform: "github" })).toEqual({ ok: false, reason: "no_flow" });
    // Each is still there for what it was started for.
    expect(await link({ ...linkFlow, sessionUserId: userId })).toMatchObject({ ok: true });
    expect(await claim(claimFlow)).toMatchObject({ ok: true });
  });

  it("marks the purpose in the state, so a callback without its cookie still lands on the right page", async () => {
    const userId = await user();
    expect(oauthPurposeFromState((await started({ purpose: "link", userId })).state)).toBe("link");
    expect(oauthPurposeFromState((await started({ purpose: "claim" })).state)).toBe("claim");
    expect(oauthPurposeFromState(null)).toBe("link");
  });
});
