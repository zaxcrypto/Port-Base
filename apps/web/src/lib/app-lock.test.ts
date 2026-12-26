import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import {
  APP_LOCK_COOKIE,
  APP_LOCK_HINT_COOKIE,
  APP_LOCK_WINDOW_MS,
  appLockCookieHeader,
  appLockHintCookieHeader,
  clearAppLockCookieHeader,
  clearAppLockHintCookieHeader,
  evaluateAppLockAccess,
  getAppLockMethods,
  isAppLockIdleExpired,
  readAppLockCookie,
  resolvePrimaryAppLockView,
  signAppLockCookie,
  verifyAppLockCookie,
} from "./app-lock";
import {
  APP_LOCK_EXTERNAL_EVENT,
  APP_LOCK_EVENT,
  isSharedAppLockBlocked,
  parseSharedAppLockState,
  reconcileAppLockWithServerStatus,
  shouldOptimisticallyUnlockAppLock,
} from "./app-lock-state";

const gateSrc = readFileSync(join(__dirname, "..", "components", "app-lock-gate.tsx"), "utf8");
const sessionSrc = readFileSync(join(__dirname, "..", "components", "session.tsx"), "utf8");
const verifyRouteSrc = readFileSync(join(__dirname, "..", "app", "api", "security", "app-lock", "verify", "route.ts"), "utf8");
const logoutRouteSrc = readFileSync(join(__dirname, "..", "app", "api", "auth", "logout", "route.ts"), "utf8");

describe("app-lock signed cookie", () => {
  beforeEach(() => {
    process.env.BETTER_AUTH_SECRET = "test-app-lock-secret-for-vitest-32chars";
  });

  it("mints and verifies an unlock cookie bound to the user, mint time, and 30-minute window", () => {
    const now = new Date("2026-01-01T12:00:00.000Z");
    const exp = now.getTime() + APP_LOCK_WINDOW_MS;
    const token = signAppLockCookie("user-123", exp, now.getTime());

    expect(APP_LOCK_WINDOW_MS).toBe(30 * 60 * 1000);
    expect(verifyAppLockCookie(token, "user-123", now)).toEqual({ expiresAt: exp, issuedAt: now.getTime() });
    expect(verifyAppLockCookie(token, "other-user", now)).toBeNull();
    expect(verifyAppLockCookie(token, "user-123", new Date(exp))).toBeNull();
    expect(verifyAppLockCookie(`${token}tampered`, "user-123", now)).toBeNull();
    expect(verifyAppLockCookie(undefined, "user-123", now)).toBeNull();
  });

  it("verifies legacy v1 cookies with issuedAt derived as exp minus the fixed 30-minute window", () => {
    const now = new Date("2026-01-01T12:00:00.000Z");
    const exp = now.getTime() + APP_LOCK_WINDOW_MS;
    // Legacy format: userId.expiry.v1-signature (no explicit mint time segment).
    const payload = `user-123.${exp}`;
    const sig = createHmac("sha256", "test-app-lock-secret-for-vitest-32chars").update(`fazer:app-lock:v1:${payload}`).digest("base64url");
    const legacy = `${payload}.${sig}`;
    expect(verifyAppLockCookie(legacy, "user-123", now)).toEqual({ expiresAt: exp, issuedAt: exp - APP_LOCK_WINDOW_MS });
    expect(verifyAppLockCookie(legacy, "user-123", new Date(exp))).toBeNull();
  });

  it("evaluates server-authoritative access: valid cookie, force-lock ordering, and idle window", () => {
    const nowMs = Date.now();
    const proof = { expiresAt: nowMs + 30 * 60_000, issuedAt: nowMs - 5_000 };
    // A valid cookie with no force-lock is unlocked.
    expect(evaluateAppLockAccess({ proof, lockedAt: null, lastActivityAt: null, timeoutMinutes: 30, nowMs }).unlocked).toBe(true);
    // A cookie minted before the force-lock is locked everywhere - editing localStorage cannot reopen it.
    expect(evaluateAppLockAccess({ proof, lockedAt: new Date(nowMs - 1_000), lastActivityAt: null, timeoutMinutes: 30, nowMs })).toEqual({ unlocked: false, reason: "force_locked" });
    // A cookie minted after the force-lock unlocks again (the user re-verified).
    const reverifyProof = { expiresAt: nowMs + 30 * 60_000, issuedAt: nowMs - 500 };
    expect(evaluateAppLockAccess({ proof: reverifyProof, lockedAt: new Date(nowMs - 1_000), lastActivityAt: new Date(nowMs - 500), timeoutMinutes: 30, nowMs }).unlocked).toBe(true);
    // Missing or expired cookies never unlock.
    expect(evaluateAppLockAccess({ proof: null, lockedAt: null, lastActivityAt: null, timeoutMinutes: 30, nowMs })).toEqual({ unlocked: false, reason: "no_cookie" });
    // The configured idle window rules: 30-minute expiry at exactly 30 minutes, but not at 1h window.
    const activity = new Date(nowMs - 31 * 60_000);
    expect(evaluateAppLockAccess({ proof, lockedAt: null, lastActivityAt: activity, timeoutMinutes: 30, nowMs })).toEqual({ unlocked: false, reason: "idle_expired" });
    expect(evaluateAppLockAccess({ proof, lockedAt: null, lastActivityAt: activity, timeoutMinutes: 60, nowMs }).unlocked).toBe(true);
    // The 5hr window tolerates 2h of idle; the 30m default does not.
    const twoHoursIdle = new Date(nowMs - 121 * 60_000);
    expect(evaluateAppLockAccess({ proof, lockedAt: null, lastActivityAt: twoHoursIdle, timeoutMinutes: 300, nowMs }).unlocked).toBe(true);
    expect(evaluateAppLockAccess({ proof, lockedAt: null, lastActivityAt: twoHoursIdle, timeoutMinutes: 120, nowMs })).toEqual({ unlocked: false, reason: "idle_expired" });
  });

  it("reads and formats HttpOnly Secure SameSite=None cookie headers for web and Telegram WebView", () => {
    const exp = Date.now() + APP_LOCK_WINDOW_MS;
    const token = signAppLockCookie("user-abc", exp);
    const header = appLockCookieHeader(token, exp);
    expect(header).toContain(`${APP_LOCK_COOKIE}=`);
    expect(header).toContain("HttpOnly");
    expect(header).toContain("Secure");
    expect(header).toContain("SameSite=None");

    const req = new Request("https://fazer.pro/api/security/app-lock/status", {
      headers: { cookie: `other=1; ${APP_LOCK_COOKIE}=${encodeURIComponent(token)}` },
    });
    expect(readAppLockCookie(req)).toBe(token);
    expect(clearAppLockCookieHeader()).toContain("Expires=Thu, 01 Jan 1970 00:00:00 GMT");
  });
});

describe("app-lock primary method resolution", () => {
  it("shows Passkey first when enabled and WebAuthn is available", () => {
    expect(resolvePrimaryAppLockView({ passkey: true, pin: true, totp: true }, true)).toBe("passkey");
  });

  it("falls back to 6-digit PIN when WebAuthn is unavailable (e.g. Telegram WebView)", () => {
    expect(resolvePrimaryAppLockView({ passkey: true, pin: true, totp: true }, false)).toBe("pin");
  });

  it("shows 6-digit PIN directly for PIN-only users", () => {
    expect(resolvePrimaryAppLockView({ passkey: false, pin: true, totp: false }, true)).toBe("pin");
    expect(resolvePrimaryAppLockView({ passkey: false, pin: true, totp: true }, true)).toBe("pin");
  });

  it("defers initial view state when passkey is enrolled so SSR never freezes PIN before /status", () => {
    expect(gateSrc).toContain('if (methods.passkey) return "checking";');
  });
});

describe("app-lock 30-minute inactivity timeout", () => {
  it("expires at and after 30 minutes of inactivity, staying active before", () => {
    const t0 = 1_700_000_000_000;
    expect(APP_LOCK_WINDOW_MS).toBe(30 * 60 * 1000);
    expect(isAppLockIdleExpired(t0, t0 + 29 * 60 * 1000)).toBe(false);
    expect(isAppLockIdleExpired(t0, t0 + 30 * 60 * 1000)).toBe(true);
    expect(isAppLockIdleExpired(t0, t0 + 45 * 60 * 1000)).toBe(true);
  });

  it("monitors pointer/keyboard/touch/scroll and visibilitychange/focus wall-clock return", () => {
    expect(gateSrc).toContain("visibilitychange");
    expect(gateSrc).toContain('"pointerdown"');
    expect(gateSrc).toContain('"keydown"');
    expect(gateSrc).toContain('"touchstart"');
    expect(gateSrc).toContain('"scroll"');
    expect(gateSrc).toContain("/api/security/app-lock/lock");
    expect(gateSrc).toContain("/api/security/app-lock/extend");
  });
});

describe("app-lock gate wiring and method chooser fallback", () => {
  it("gates authenticated app shell before mounting children and exempts public/onboarding routes", () => {
    expect(sessionSrc).toContain("<AppLockGate");
    expect(sessionSrc).toContain("needsAppLock");
    expect(sessionSrc).toContain("waitingForAuthGate");
    // Session hydration never renders a blank screen - the branded boot screen fills it.
    expect(sessionSrc).toContain("FazerBootScreen");
    expect(sessionSrc).toContain('pathname === "/sign-in"');
    expect(sessionSrc).toContain('pathname === "/setup"');
    expect(sessionSrc).toContain('pathname === "/claim"');
    expect(sessionSrc).toContain('pathname === "/terms"');
    // Children only mount inside AppLockGate once state.kind === "unlocked".
    expect(gateSrc).toMatch(/if \(state\.kind === "unlocked"\) \{\s*return <>\{children\}<\/>;\s*\}/);
  });

  it("renders the FAZER_WIZARD sheet over the blurred home skeleton, never a bare page", () => {
    expect(gateSrc).toContain("BlurredHomeSkeleton");
    expect(gateSrc).toContain("/brand/fazer-icon-3d.svg");
    expect(gateSrc).toContain("Enter your 6-digit Payment PIN");
    expect(gateSrc).not.toContain("Wordmark");
  });

  it("renders the branded boot screen only while checking - the unlock sheet can never flash", () => {
    // The checking early-return must render FazerBootScreen alone, before any
    // sheet markup exists, so the unlock sheet cannot flash on refresh.
    expect(gateSrc).toMatch(
      /if \(state\.kind === "checking"\)[\s\S]{0,200}return <FazerBootScreen \/>;/,
    );
    const checkingIdx = gateSrc.indexOf('state.kind === "checking"');
    const sheetIdx = gateSrc.indexOf('aria-label="Verify your identity"');
    expect(checkingIdx).toBeGreaterThanOrEqual(0);
    expect(sheetIdx).toBeGreaterThan(checkingIdx);
  });

  it("never mounts protected children before server verification - zero optimistic-unlock flash", () => {
    // Zero-flash invariant: initial state is always "checking" and only a server-confirmed
    // status answer unlocks. Editing localStorage or the hint cookie in DevTools can never
    // reveal balances or transaction forms, not even for a frame.
    expect(gateSrc).toContain('serverLockState?: "unlocked" | "locked" | "checking"');
    expect(gateSrc).toContain('if (serverLockState === "unlocked") return { kind: "unlocked", methods };');
    expect(gateSrc).toContain('if (serverLockState === "locked") return { kind: "locked", methods };');
    expect(gateSrc).toContain('return { kind: "checking" };');
    expect(gateSrc).not.toContain("shouldOptimisticallyUnlockAppLock");
    expect(gateSrc).not.toContain("hasAppLockHint");
    expect(gateSrc).toContain("/api/security/app-lock/status");
    expect(gateSrc).toMatch(/if \(state\.kind === "unlocked"\) \{\s*return <>\{children\}<\/>;\s*\}/);
    // verify/extend mint the hint alongside the signed cookie; lock/logout clear it.
    expect(verifyRouteSrc).toContain("appLockHintCookieHeader");
    expect(logoutRouteSrc).toContain("clearAppLockHintCookieHeader");
    expect(appLockHintCookieHeader(Date.now())).toContain(`${APP_LOCK_HINT_COOKIE}=1`);
    expect(appLockHintCookieHeader(Date.now())).not.toContain("HttpOnly");
    expect(clearAppLockHintCookieHeader()).toContain("Expires=Thu, 01 Jan 1970 00:00:00 GMT");
  });


  it("uses only server-verified initial lock state and reports unlock completion to the unlock route", () => {
    expect(gateSrc).toContain("serverMethods?: AppLockMethods");
    expect(gateSrc).toContain("onUnlocked?.()");
    expect(gateSrc).toContain("lockViewFor(methods, webAuthnOk)");
    expect(gateSrc).toContain('if (effectiveView === "passkey") void verifyPasskey();');
    expect(gateSrc).toContain('effectiveView === "passkey"');
    expect(gateSrc).not.toContain('view === "passkey"');
    expect(gateSrc).not.toContain("localStorage.getItem(APP_LOCK_STORAGE_KEY)");
    expect(gateSrc).not.toContain("APP_LOCK_HINT_COOKIE");

    const unlockPage = readFileSync(join(__dirname, "..", "app", "unlock", "page.tsx"), "utf8");
    const unlockView = readFileSync(join(__dirname, "..", "app", "unlock", "unlock-view.tsx"), "utf8");
    expect(unlockPage).toContain('if (!bootstrap.initialUser) redirect("/sign-in")');
    expect(unlockPage).toContain("if (!bootstrap.appLockLocked) redirect(nextPath)");
    expect(unlockView).toContain('serverLockState="locked"');
    expect(unlockView).toContain("onUnlocked={() => router.replace(targetPath)}");
    expect(unlockView).toContain("<BlurredHomeSkeleton />");
    expect(sessionSrc).toContain('pathname === "/unlock"');

    // Protected shell stays in-place on the requested route instead of redirecting through /unlock
    // or triggering a full-page reload on unlock.
    const bootstrapSrc = readFileSync(join(__dirname, "server-shell-bootstrap.ts"), "utf8");
    const appShellSrc = readFileSync(join(__dirname, "..", "components", "app-shell.tsx"), "utf8");
    expect(bootstrapSrc).not.toContain('redirect(`/unlock');
    expect(appShellSrc).toContain("<ShellAppLockGate>{shell}</ShellAppLockGate>");
    expect(gateSrc).not.toContain("window.location.reload");
  });

  it("supports Verify another way switching to Authenticator App TOTP and server-side TOTP verification", () => {
    expect(gateSrc).toContain("Verify another way");
    expect(gateSrc).toContain("Authenticator App");
    expect(gateSrc).toContain('method: "totp"');
    expect(gateSrc).toContain("Sign out");
    expect(verifyRouteSrc).toContain("verifyUserTotp");
    expect(verifyRouteSrc).toContain("verifyCurrentPin");
    expect(verifyRouteSrc).toContain("verifyMfaPasskeyAssertion");
    expect(logoutRouteSrc).toContain("clearAppLockCookieHeader");
  });
});

describe("cross-tab app lock state", () => {
  it("locks fresh tabs when shared state is locked or idle-expired even with the cookie hint", () => {
    const now = 1_800_000_000_000;
    expect(shouldOptimisticallyUnlockAppLock(now, true, { locked: true, lastActiveAt: now, updatedAt: now })).toBe(false);
    const expired = { locked: false, lastActiveAt: now - APP_LOCK_WINDOW_MS, updatedAt: now };
    expect(isSharedAppLockBlocked(expired, now)).toBe(true);
    expect(shouldOptimisticallyUnlockAppLock(now, true, expired)).toBe(false);
    expect(shouldOptimisticallyUnlockAppLock(now, true, { locked: false, lastActiveAt: now - 1, updatedAt: now })).toBe(true);
  });

  it("parses shared state defensively and fails closed on corrupt input", () => {
    expect(parseSharedAppLockState('{"locked":false,"lastActiveAt":1,"updatedAt":2}')).toEqual({ locked: false, lastActiveAt: 1, updatedAt: 2 });
    expect(parseSharedAppLockState("not-json")).toBeNull();
    expect(parseSharedAppLockState('{"locked":"yes","lastActiveAt":1,"updatedAt":2}')).toBeNull();
    expect(parseSharedAppLockState(null)).toBeNull();
  });

  it("persists and listens for shared lock state across storage events and BroadcastChannel", () => {
    expect(gateSrc).toContain("APP_LOCK_STORAGE_KEY");
    expect(gateSrc).toContain("APP_LOCK_CHANNEL");
    expect(gateSrc).toContain('window.addEventListener("storage", onStorage)');
    expect(gateSrc).toContain("new BroadcastChannel(APP_LOCK_CHANNEL)");
    expect(gateSrc).toContain("writeSharedAppLockState({ locked: true");
    expect(gateSrc).toContain("writeSharedAppLockState({ locked: false");
    expect(gateSrc).toContain("isSharedAppLockBlocked(shared, now, windowMsRef.current)");
  });

  it("does not clear or reset shared app lock state during sign-in or OAuth completion", () => {
    const signIn = readFileSync(join(__dirname, "..", "app", "sign-in", "sign-in-form.tsx"), "utf8");
    expect(signIn).not.toContain("APP_LOCK_STORAGE_KEY");
    expect(signIn).not.toContain("writeSharedAppLockState");
    expect(sessionSrc).toContain('pathname === "/panel/auth-complete"');
    expect(sessionSrc).toContain('pathname === "/panel/signed-in"');
  });

  it("heals stale partitioned localStorage across x.com/github.com when the server unlock lease is valid", () => {
    const now = 1_800_000_000_000;
    const serverUnlockedAt = now - 60_000; // unlocked on fazer.pro or popup 1 minute ago
    const expiresAt = new Date(serverUnlockedAt + APP_LOCK_WINDOW_MS).toISOString();

    // Case 1: x.com partitioned localStorage held locked: true from before the unlock (or 3s clock skew ahead).
    const staleLocked = { locked: true, lastActiveAt: 0, updatedAt: now - 120_000 };
    const healedFromLocked = reconcileAppLockWithServerStatus(
      { unlocked: true, expiresAt },
      staleLocked,
      now,
      APP_LOCK_WINDOW_MS,
      now - 3_000,
    );
    expect(healedFromLocked.unlocked).toBe(true);
    expect(healedFromLocked.shouldLockServer).toBe(false);
    expect(healedFromLocked.nextShared).toMatchObject({ locked: false, lastActiveAt: serverUnlockedAt + 3_000 });

    // Case 2: github.com partitioned localStorage held an expired lastActiveAt from yesterday.
    const staleExpired = { locked: false, lastActiveAt: now - APP_LOCK_WINDOW_MS - 10_000, updatedAt: now - APP_LOCK_WINDOW_MS };
    const healedFromExpired = reconcileAppLockWithServerStatus({ unlocked: true, expiresAt }, staleExpired, now);
    expect(healedFromExpired.unlocked).toBe(true);
    expect(healedFromExpired.shouldLockServer).toBe(false);
    expect(healedFromExpired.nextShared.lastActiveAt).toBe(serverUnlockedAt);

    // Case 3: explicit lock written strictly AFTER the server cookie unlock still locks and clears server cookie.
    const newerExplicitLock = { locked: true, lastActiveAt: serverUnlockedAt, updatedAt: serverUnlockedAt + 5_000 };
    const lockedRes = reconcileAppLockWithServerStatus({ unlocked: true, expiresAt }, newerExplicitLock, now);
    expect(lockedRes.unlocked).toBe(false);
    expect(lockedRes.shouldLockServer).toBe(true);

    // Case 4: when server reports unlocked: false, always stay locked without calling /lock redundantly.
    const serverLockedRes = reconcileAppLockWithServerStatus({ unlocked: false, expiresAt: null }, null, now);
    expect(serverLockedRes.unlocked).toBe(false);
    expect(serverLockedRes.shouldLockServer).toBe(false);
  });

  it("wires cross-surface extension sync events into AppLockGate and keeps /api/notifications/latest independent of App Lock", () => {
    expect(gateSrc).toContain("reconcileAppLockWithServerStatus");
    expect(gateSrc).toContain("APP_LOCK_EXTERNAL_EVENT");
    expect(APP_LOCK_EVENT).toBe("fazer:app-lock-state");
    expect(APP_LOCK_EXTERNAL_EVENT).toBe("fazer:app-lock-external");

    const latestRouteSrc = readFileSync(join(__dirname, "..", "app", "api", "notifications", "latest", "route.ts"), "utf8");
    const sessionLibSrc = readFileSync(join(__dirname, "session.ts"), "utf8");
    expect(latestRouteSrc).toContain("requireUser()");
    expect(latestRouteSrc).not.toContain("verifyAppLockCookie");
    expect(sessionLibSrc).not.toContain("verifyAppLockCookie");
  });

  it("arms the lock for a legacy Security Password account and only leaves methodless accounts unlocked", async () => {
    function makeMethodsDb(hash: string | null) {
      let queryIndex = 0;
      return {
        select() {
          return {
            from() {
              return {
                where() {
                  return {
                    limit() {
                      const idx = queryIndex++;
                      if (idx === 0) return Promise.resolve([]); // passkeys
                      if (idx === 1) return Promise.resolve(hash ? [{ hash }] : []); // approvalPasswords
                      return Promise.resolve([]); // userMfaSettings
                    },
                  };
                },
              };
            },
          };
        },
      };
    }

    const legacyMethods = await getAppLockMethods(makeMethodsDb("scrypt:legacy-password-hash") as never, "user-dev");
    expect(legacyMethods.pin).toBe(false);
    // A legacy hash is still a credential: it arms the lock (upgrade-to-PIN unlock), never Home.
    expect(legacyMethods.legacyPassword).toBe(true);
    const pinMethods = await getAppLockMethods(makeMethodsDb("pin:v1:scrypt-pin-hash") as never, "user-dev");
    expect(pinMethods.pin).toBe(true);

    const statusRouteSrc = readFileSync(join(__dirname, "..", "app", "api", "security", "app-lock", "status", "route.ts"), "utf8");
    expect(statusRouteSrc).toContain("hasPaymentPin: false");
    expect(statusRouteSrc).toContain("locked: false");
    expect(statusRouteSrc).toContain("if (!isAppLockArmed(prefs.enabled, methods))");

    expect(gateSrc).not.toContain("data.hasPaymentPin === false");
    expect(gateSrc).toContain("PIN_NOT_SET");
    expect(gateSrc).toContain("Create your 6-digit Payment PIN");
    expect(gateSrc).toContain("Confirm your 6-digit Payment PIN");
    expect(gateSrc).toContain('view === "checking" || (view === "pin" && !methods.pin) ? lockViewFor(methods, webAuthnOk) : view');
  });

  it("gates the session-loading window for returning users so locked boot never flashes home", () => {
    // A cached session summary means this browser almost certainly holds a signed-in,
    // PIN-carrying account: the gate must activate in its fail-closed checking state from
    // frame 1 instead of letting the panel home mount optimistically and flash balances
    // before the lock screen.
    expect(sessionSrc).toContain(
      'const potentiallyLocked = session.status === "loading" && (cachedSessionUser !== null || extensionAuthenticatedUserId !== null);',
    );
    expect(sessionSrc).toContain("|| potentiallyLocked)");
    expect(sessionSrc).toContain("cachedSessionUser?.id ?? extensionAuthenticatedUserId");
    // The cached-user read must be declared before needsAppLock consumes it.
    const readIdx = sessionSrc.indexOf("const cachedSessionUser = useCachedSessionUser();");
    const useIdx = sessionSrc.indexOf("const potentiallyLocked");
    expect(readIdx).toBeGreaterThan(-1);
    expect(useIdx).toBeGreaterThan(readIdx);
    // Exactly one declaration remains (no duplicate after the reorder).
    expect(sessionSrc.split("const cachedSessionUser = useCachedSessionUser();").length - 1).toBe(1);
  });

  it("keeps the locked boot on one continuous splash: checking renders the boot screen behind the shell splash", () => {
    // While the gate checks the lease it renders the same FazerBootScreen the shell splash
    // already shows, so the reveal lands either directly on the lock screen or on an identical
    // logo frame - never a second, visually distinct loading screen after a home flash.
    expect(gateSrc).toContain("if (!checkingStalled) return <FazerBootScreen />");
    expect(gateSrc).toContain("useExtensionReady(state.kind === \"locked\")");
    // Protected children still never mount before the server verifies the lease.
    expect(sessionSrc).toContain("active={needsAppLock}");
  });

  it("isolates App Lock optimistic unlock state per userId and clears on account switch", () => {
    const now = 1_800_000_000_000;
    const userAShared = { locked: false, lastActiveAt: now, updatedAt: now, userId: "user-A" };
    expect(shouldOptimisticallyUnlockAppLock(now, true, userAShared, "user-A")).toBe(true);
    expect(shouldOptimisticallyUnlockAppLock(now, true, userAShared, "user-B")).toBe(false);
    expect(shouldOptimisticallyUnlockAppLock(now, true, { locked: false, lastActiveAt: now, updatedAt: now }, "user-B")).toBe(false);

    const resetSrc = readFileSync(join(__dirname, "client-state-reset.ts"), "utf8");
    expect(resetSrc).toContain("clearSharedAppLockState");
  });
});
