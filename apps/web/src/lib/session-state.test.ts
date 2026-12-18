import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  SESSION_FETCH_TIMEOUT_MS,
  SESSION_REVALIDATE_MIN_MS,
  accountChrome,
  authChrome,
  safeNext,
  sessionHasAppLockCredential,
  sessionRetryDelay,
  sessionRevalidateDelay,
  settleSession,
  shouldRevalidateSession,
  toSession,
} from "./session-state";

const user = { id: "u_1", email: "sam@example.com", name: "Sam", avatarUrl: null };
const security = { password: true, resetAfter: null };

describe("toSession", () => {
  it("reads a signed-in user, and whether they have set a password", () => {
    expect(toSession(200, { user, security })).toEqual({ status: "signed-in", user, security });
    const waiting = { password: true, resetAfter: "2026-10-31T12:00:00.000Z" };
    expect(toSession(200, { user, security: waiting })).toEqual({ status: "signed-in", user, security: waiting });
  });

  it("treats 401 as signed out", () => {
    expect(toSession(401, { error: { code: "UNAUTHORIZED", message: "Sign in first" } })).toEqual({
      status: "signed-out",
    });
  });

  it("carries the server network mode preference only when it is an exact valid value", () => {
    expect(toSession(200, { user, security, selectedNetworkMode: "testnet" })).toEqual({
      status: "signed-in",
      user,
      security,
      networkMode: "testnet",
    });
    expect(toSession(200, { user, security, selectedNetworkMode: "mainnet" })).toEqual({
      status: "signed-in",
      user,
      security,
      networkMode: "mainnet",
    });
    // Missing or malformed values must never reach the client store.
    expect(toSession(200, { user, security })).toEqual({ status: "signed-in", user, security });
    expect(toSession(200, { user, security, selectedNetworkMode: "TESTNET" })).toEqual({
      status: "signed-in",
      user,
      security,
    });
    // A signed-out answer carries no preference, so boot hydration stays a no-op for it.
    expect(toSession(401, null)).toEqual({ status: "signed-out" });
  });

  it("carries betaRequired only when the server marks the signed-in user as gated", () => {
    expect(toSession(200, { user, security, betaRequired: true })).toEqual({
      status: "signed-in",
      user,
      security,
      betaRequired: true,
    });
    // Absent or false means no gate state reaches the client at all.
    expect(toSession(200, { user, security })).toEqual({ status: "signed-in", user, security });
    expect(toSession(200, { user, security, betaRequired: false })).toEqual({ status: "signed-in", user, security });
    // A malformed value must never hold a user at the gate.
    expect(toSession(200, { user, security, betaRequired: "true" })).toEqual({ status: "signed-in", user, security });
  });

  it("treats a missing or unfinished API as unavailable", () => {
    expect(toSession(404, null)).toEqual({ status: "unavailable" });
    expect(toSession(501, { error: { code: "NOT_IMPLEMENTED", message: "Not yet" } })).toEqual({
      status: "unavailable",
    });
  });

  it("rejects a malformed user", () => {
    expect(toSession(200, { user: { id: "u_1" }, security })).toEqual({ status: "unavailable" });
    expect(toSession(200, { user })).toEqual({ status: "unavailable" });
    expect(toSession(200, "nope")).toEqual({ status: "unavailable" });
  });
});

describe("authChrome", () => {
  const signedIn = { status: "signed-in" as const, user, security };

  it("shows the profile only for a confirmed signed-in session", () => {
    expect(authChrome(signedIn)).toBe("profile");
  });

  it("shows Sign in only for a confirmed signed-out session", () => {
    expect(authChrome({ status: "signed-out" })).toBe("sign-in");
  });

  it("never claims signed-out for pending or inconclusive states", () => {
    // The split-state regression: a loading, rate-limited (429), 5xx, or offline refresh must
    // render the pending skeleton - never the Sign in button - while data APIs still succeed.
    expect(authChrome({ status: "loading" })).toBe("pending");
    expect(authChrome({ status: "unavailable" })).toBe("pending");
    expect(authChrome({ status: "mfa-required", methods: { totp: true, passkey: false, password: false } })).toBe("pending");
  });
});

describe("accountChrome", () => {
  const signedIn = { status: "signed-in" as const, user, security };

  it("prefers the confirmed session user over any cached summary", () => {
    expect(accountChrome(signedIn, user)).toBe("profile");
    expect(accountChrome(signedIn, null)).toBe("profile");
  });

  it("shows Sign in for a confirmed signed-out even when a stale cache exists", () => {
    expect(accountChrome({ status: "signed-out" }, user)).toBe("sign-in");
    expect(accountChrome({ status: "signed-out" }, null)).toBe("sign-in");
  });

  it("keeps the hydrated profile pill alive through every pending state", () => {
    // The profile bar + Sign Out must never collapse to a skeleton while the session
    // check is in flight, failing, or gated - wallet sync state plays no part.
    expect(accountChrome({ status: "loading" }, user)).toBe("cached-profile");
    expect(accountChrome({ status: "unavailable" }, user)).toBe("cached-profile");
    expect(
      accountChrome(
        { status: "mfa-required", methods: { totp: true, passkey: false, password: false } },
        user,
      ),
    ).toBe("cached-profile");
  });

  it("exits into a retry fallback after a failed check with no cached user", () => {
    expect(accountChrome({ status: "unavailable" }, null)).toBe("retry");
  });

  it("shows the bounded skeleton only for an in-flight first check", () => {
    expect(accountChrome({ status: "loading" }, null)).toBe("skeleton");
    expect(
      accountChrome(
        { status: "mfa-required", methods: { totp: true, passkey: false, password: false } },
        null,
      ),
    ).toBe("skeleton");
  });
});

describe("SESSION_FETCH_TIMEOUT_MS", () => {
  it("bounds a single /api/me read so loading can never stick", () => {
    expect(SESSION_FETCH_TIMEOUT_MS).toBe(6_000);
  });
});

describe("settleSession", () => {
  const signedIn = { status: "signed-in" as const, user, security };
  const signedOut = { status: "signed-out" as const };
  const unavailable = { status: "unavailable" as const };

  it("keeps the last known session when a refresh fails transiently", () => {
    // A signed-in user whose /api/me hits a 5xx/429 must stay signed in everywhere.
    expect(settleSession(signedIn, unavailable)).toBe(signedIn);
    expect(settleSession(signedOut, unavailable)).toBe(signedOut);
    expect(settleSession({ status: "mfa-required", methods: { totp: true, passkey: false, password: false } }, unavailable)).toEqual(
      { status: "mfa-required", methods: { totp: true, passkey: false, password: false } },
    );
  });

  it("records an inconclusive first fetch instead of guessing", () => {
    expect(settleSession({ status: "loading" }, unavailable)).toEqual({ status: "unavailable" });
  });

  it("lets every conclusive answer through, in both directions", () => {
    expect(settleSession(signedOut, signedIn)).toBe(signedIn);
    expect(settleSession(signedIn, signedOut)).toBe(signedOut);
    expect(settleSession(signedIn, signedIn)).toBe(signedIn);
  });
});

describe("sessionRetryDelay", () => {
  it("grows with consecutive failures and stays bounded", () => {
    expect(sessionRetryDelay(1)).toBe(2000);
    expect(sessionRetryDelay(2)).toBe(5000);
    expect(sessionRetryDelay(3)).toBe(15000);
    expect(sessionRetryDelay(4)).toBe(30000);
    expect(sessionRetryDelay(50)).toBe(30000);
    expect(sessionRetryDelay(0)).toBe(2000);
  });
});

describe("sessionRevalidateDelay", () => {
  it("uses a 60s opportunistic cooldown", () => {
    expect(SESSION_REVALIDATE_MIN_MS).toBe(60_000);
  });

  it("fetches now once the cooldown has passed", () => {
    expect(sessionRevalidateDelay(0, SESSION_REVALIDATE_MIN_MS)).toBe(0);
    expect(sessionRevalidateDelay(1000, 1000 + SESSION_REVALIDATE_MIN_MS + 1)).toBe(0);
  });

  it("reports the remaining cooldown inside the window", () => {
    expect(sessionRevalidateDelay(1000, 1000)).toBe(SESSION_REVALIDATE_MIN_MS);
    expect(sessionRevalidateDelay(1000, 4000)).toBe(SESSION_REVALIDATE_MIN_MS - 3000);
  });
});

describe("shouldRevalidateSession", () => {
  it("is true exactly when the cooldown has elapsed", () => {
    expect(shouldRevalidateSession(0, SESSION_REVALIDATE_MIN_MS)).toBe(true);
    expect(shouldRevalidateSession(1000, 1000 + SESSION_REVALIDATE_MIN_MS)).toBe(true);
    expect(shouldRevalidateSession(1000, 1000 + SESSION_REVALIDATE_MIN_MS - 1)).toBe(false);
  });
});

describe("session provider opportunistic revalidation", () => {
  const src = readFileSync(new URL("../components/session.tsx", import.meta.url), "utf8");

  it("drops triggers inside the 60s cooldown instead of deferring them", () => {
    expect(src).toContain("sessionRevalidateDelay(lastFetched.current, Date.now()) > 0) return;");
    expect(src).not.toContain("let deferred");
    expect(src).not.toContain("clearTimeout(deferred)");
  });

  it("keeps storage and SESSION_REFRESH_EVENT refreshes immediate", () => {
    expect(src).toContain("refreshNow(true)");
    expect(src).toContain("window.addEventListener(SESSION_REFRESH_EVENT, onSessionRefreshEvent)");
    expect(src).toContain('window.addEventListener("storage", onStorage)');
  });
});

describe("safeNext", () => {
  it("keeps same-site paths", () => {
    expect(safeNext("/send?to=sam")).toBe("/send?to=sam");
    expect(safeNext("/settings")).toBe("/settings");
  });

  it("falls back to the wallet for anything else", () => {
    expect(safeNext(null)).toBe("/wallet");
    expect(safeNext("")).toBe("/wallet");
    expect(safeNext("https://evil.example")).toBe("/wallet");
    expect(safeNext("//evil.example")).toBe("/wallet");
    expect(safeNext("/\\evil.example")).toBe("/wallet");
  });

  it("rejects control characters and whitespace, raw or percent-encoded", () => {
    // Browsers strip tab/newline out of URLs while parsing, so these reassemble into
    // protocol-relative external navigations if they ever reach the address bar.
    expect(safeNext("/\t/evil.example")).toBe("/wallet");
    expect(safeNext("/%09/evil.example")).toBe("/wallet");
    expect(safeNext("/%09%09/evil.example")).toBe("/wallet");
    expect(safeNext("/%5C%5Cevil.example")).toBe("/wallet");
    expect(safeNext("/%5cevil.example")).toBe("/wallet");
    expect(safeNext("/%1f/x")).toBe("/wallet");
    expect(safeNext("/%1F/x")).toBe("/wallet");
    expect(safeNext("/%7f/x")).toBe("/wallet");
    expect(safeNext("/%00/x")).toBe("/wallet");
    expect(safeNext("/send evil.example")).toBe("/wallet");
    expect(safeNext("/\n/evil.example")).toBe("/wallet");
    expect(safeNext("/\u007f/x")).toBe("/wallet");
  });

  it("keeps ordinary percent-encoded values in paths and query strings", () => {
    expect(safeNext("/send/x/alice?name=foo%20bar")).toBe("/send/x/alice?name=foo%20bar");
    expect(safeNext("/")).toBe("/");
  });

  it("requires a plain ASCII alphanumeric as the first path character", () => {
    expect(safeNext("/%20ok")).toBe("/wallet");
    expect(safeNext("/-dash")).toBe("/wallet");
    expect(safeNext("/_underscore")).toBe("/wallet");
    expect(safeNext("/.hidden")).toBe("/wallet");
  });

  it("never sends people back to sign-in, or to setting up", () => {
    expect(safeNext("/sign-in")).toBe("/wallet");
    expect(safeNext("/sign-in?next=/send")).toBe("/wallet");
    expect(safeNext("/setup")).toBe("/wallet");
    expect(safeNext("/setup?next=/send")).toBe("/wallet");
  });
});

describe("sessionHasAppLockCredential", () => {
  const base = { password: false, resetAfter: null };

  it("is true for passkey-only accounts", () => {
    expect(
      sessionHasAppLockCredential({ ...base, mfaMethods: { totp: false, passkey: true, password: false } }),
    ).toBe(true);
  });

  it("is true for TOTP-only accounts", () => {
    expect(
      sessionHasAppLockCredential({ ...base, mfaMethods: { totp: true, passkey: false, password: false } }),
    ).toBe(true);
  });

  it("is true for PIN-only accounts", () => {
    expect(sessionHasAppLockCredential({ ...base, pin: true })).toBe(true);
    expect(
      sessionHasAppLockCredential({ ...base, mfaMethods: { totp: false, passkey: false, pin: true, password: false } }),
    ).toBe(true);
  });

  it("is true for legacy password accounts", () => {
    expect(sessionHasAppLockCredential({ ...base, password: true })).toBe(true);
    expect(
      sessionHasAppLockCredential({ ...base, mfaMethods: { totp: false, passkey: false, password: true } }),
    ).toBe(true);
  });

  it("is false for methodless accounts", () => {
    expect(sessionHasAppLockCredential(base)).toBe(false);
    expect(
      sessionHasAppLockCredential({ ...base, mfaMethods: { totp: false, passkey: false, password: false } }),
    ).toBe(false);
  });

  it("is what the session provider checks for the App Lock gate", () => {
    const src = readFileSync(new URL("../components/session.tsx", import.meta.url), "utf8");
    expect(src).toContain("sessionHasAppLockCredential(session.security)");
  });
});
