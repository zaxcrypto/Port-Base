import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { APP_LOCK_TIMEOUT_OPTIONS_MINUTES } from "./app-lock";
import { TMA_APP_LOCK_ALIVE_KEY, hasTmaAppLockAliveMarker, markTmaAppLockAlive } from "./app-lock-state";

const gateSrc = readFileSync(join(__dirname, "..", "components", "app-lock-gate.tsx"), "utf8");
const settingsSrc = readFileSync(join(__dirname, "..", "app", "(app)", "settings", "security-settings.tsx"), "utf8");
const statusRouteSrc = readFileSync(join(__dirname, "..", "app", "api", "security", "app-lock", "status", "route.ts"), "utf8");
const verifyRouteSrc = readFileSync(join(__dirname, "..", "app", "api", "security", "app-lock", "verify", "route.ts"), "utf8");
const extendRouteSrc = readFileSync(join(__dirname, "..", "app", "api", "security", "app-lock", "extend", "route.ts"), "utf8");
const lockRouteSrc = readFileSync(join(__dirname, "..", "app", "api", "security", "app-lock", "lock", "route.ts"), "utf8");
const settingsLibSrc = readFileSync(join(__dirname, "settings.ts"), "utf8");
const contractSrc = readFileSync(join(__dirname, "api", "contract.ts"), "utf8");
const schemaSrc = readFileSync(join(__dirname, "..", "db", "schema.ts"), "utf8");
const appLockLibSrc = readFileSync(join(__dirname, "app-lock.ts"), "utf8");

describe("app lock settings controls", () => {
  it("persists appLockEnabled and appLockTimeoutMinutes with exact timeout options", () => {
    expect(APP_LOCK_TIMEOUT_OPTIONS_MINUTES).toEqual([30, 60, 120, 300]);
    expect(schemaSrc).toContain('boolean("app_lock_enabled").notNull().default(true)');
    expect(schemaSrc).toContain('integer("app_lock_timeout_minutes").notNull().default(30)');
    expect(schemaSrc).toContain("settings_app_lock_timeout_known");
    expect(schemaSrc).toContain("in (30, 60, 120, 300)");
    expect(contractSrc).toContain("appLockEnabled");
    expect(contractSrc).toContain("appLockTimeoutMinutes");
    expect(contractSrc).toContain("z.literal(30)");
    expect(contractSrc).toContain("z.literal(300)");
  });

  it("requires step-up verification when disabling app lock or extending the timeout, never when tightening", () => {
    expect(settingsLibSrc).toContain("Boolean(current.appLockEnabled ?? true) && !Boolean(next.appLockEnabled ?? true)");
    expect(settingsLibSrc).toContain("(next.appLockTimeoutMinutes ?? 30) > (current.appLockTimeoutMinutes ?? 30)");
  });

  it("renders the master toggle, timeout dropdown with exact labels, and Lock Now in settings", () => {
    expect(settingsSrc).toContain('label="App Lock"');
    expect(settingsSrc).toContain("Auto-lock after");
    // The picker is Fazer's canonical curved Select, never a native OS dropdown.
    expect(settingsSrc).toContain('value="30"');
    expect(settingsSrc).toContain('value="60"');
    expect(settingsSrc).toContain('value="120"');
    expect(settingsSrc).toContain('value="300"');
    expect(settingsSrc).toContain(">30 mins</SelectItem>");
    expect(settingsSrc).toContain(">1 hr</SelectItem>");
    expect(settingsSrc).toContain(">2 hr</SelectItem>");
    expect(settingsSrc).toContain(">5 hr</SelectItem>");
    expect(settingsSrc).toContain('rounded-[28px]');
    expect(settingsSrc).not.toContain("<select");
    expect(settingsSrc).toContain("Lock Now");
    expect(settingsSrc).toContain("/api/security/app-lock/lock");
    // Off-state clearly states payments still verify - payment verification never depends on App Lock.
    expect(settingsSrc).toContain("App entry lock is off. Every payment still requires verification.");
    expect(settingsSrc).toContain("applyExternalAppLockState");
  });

  it("stores server-authoritative lock state in a dedicated table, never in client storage", () => {
    expect(schemaSrc).toContain('pgTable("user_app_lock_state"');
    expect(schemaSrc).toContain('timestamp("locked_at"');
    expect(schemaSrc).toContain('timestamp("unlocked_at"');
    expect(schemaSrc).toContain('timestamp("last_activity_at"');
    expect(lockRouteSrc).toContain("recordAppLockLocked");
    expect(verifyRouteSrc).toContain("recordAppLockUnlock");
    expect(extendRouteSrc).toContain("recordAppLockActivity");
  });

  it("mints unlock cookies with the configured timeout instead of a hardcoded window", () => {
    expect(verifyRouteSrc).toContain("prefs.timeoutMinutes * 60_000");
    expect(verifyRouteSrc).not.toContain("APP_LOCK_WINDOW_MS");
    expect(extendRouteSrc).toContain("prefs.timeoutMinutes * 60_000");
    expect(statusRouteSrc).toContain("timeoutMinutes: prefs.timeoutMinutes");
  });
});

describe("telegram mini app close-and-reopen lock", () => {
  it("force-locks on visibilitychange hidden, pagehide, and SDK deactivated while unlocked in TMA", () => {
    expect(gateSrc).toContain('document.visibilityState === "hidden"');
    expect(gateSrc).toContain('"pagehide"');
    expect(gateSrc).toContain('"deactivated"');
    expect(gateSrc).toContain('navigator.sendBeacon?.("/api/security/app-lock/lock"');
    expect(gateSrc).toContain("keepalive: true");
  });

  it("requires unlock on cold Mini App launches even with a surviving cookie jar", () => {
    expect(gateSrc).toContain("hasTmaAppLockAliveMarker");
    expect(gateSrc).toContain("isTmaRef.current && !hasTmaAppLockAliveMarker()");
    expect(TMA_APP_LOCK_ALIVE_KEY).toBe("fazer:tma-app-lock-alive");
  });

  it("marks the session alive on every unlocked write so in-session reloads stay unlocked", () => {
    const stateLibSrc = readFileSync(join(__dirname, "app-lock-state.ts"), "utf8");
    expect(stateLibSrc).toContain("if (!state.locked)");
    expect(stateLibSrc).toContain("markTmaAppLockAlive()");
  });

  it("marker helpers fail safe: storage errors never trust a cold launch", () => {
    // Without a window (SSR) or with throwing storage, reads are false and writes never throw.
    expect(hasTmaAppLockAliveMarker()).toBe(false);
    expect(() => markTmaAppLockAlive()).not.toThrow();
  });
});

describe("sensitive money and profile enforcement while locked", () => {
  const enforced = [
    ["wallet", join(__dirname, "..", "app", "api", "wallet", "route.ts")],
    ["wallet stream", join(__dirname, "..", "app", "api", "wallet", "stream", "route.ts")],
    ["notifications", join(__dirname, "..", "app", "api", "notifications", "route.ts")],
    ["notifications latest", join(__dirname, "..", "app", "api", "notifications", "latest", "route.ts")],
    ["chat stream", join(__dirname, "..", "app", "api", "chat", "stream", "route.ts")],
    ["chat conversations", join(__dirname, "..", "app", "api", "chat", "conversations", "route.ts")],
    ["bridge stream", join(__dirname, "..", "app", "api", "bridge", "stream", "route.ts")],
    ["bridge history", join(__dirname, "..", "app", "api", "bridge", "history", "route.ts")],
    ["bridge quote", join(__dirname, "..", "app", "api", "bridge", "quote", "route.ts")],
    ["bridge burn", join(__dirname, "..", "app", "api", "bridge", "burn", "route.ts")],
    ["bridge burn status", join(__dirname, "..", "app", "api", "bridge", "burn", "status", "route.ts")],
    ["bridge claim", join(__dirname, "..", "app", "api", "bridge", "claim", "route.ts")],
    ["bridge history check", join(__dirname, "..", "app", "api", "bridge", "history", "check", "route.ts")],
    ["bridge history mint", join(__dirname, "..", "app", "api", "bridge", "history", "mint", "route.ts")],
    ["gateway balance", join(__dirname, "..", "app", "api", "gateway", "balance", "route.ts")],
    ["gateway history", join(__dirname, "..", "app", "api", "gateway", "history", "route.ts")],
    ["gateway quote", join(__dirname, "..", "app", "api", "gateway", "quote", "route.ts")],
    ["gateway deposit quote", join(__dirname, "..", "app", "api", "gateway", "deposit", "quote", "route.ts")],
    ["gateway deposit", join(__dirname, "..", "app", "api", "gateway", "deposit", "route.ts")],
    ["gateway mint", join(__dirname, "..", "app", "api", "gateway", "mint", "route.ts")],
    ["payments", join(__dirname, "..", "app", "api", "payments", "route.ts")],
    ["payment detail", join(__dirname, "..", "app", "api", "payments", "[id]", "route.ts")],
    ["payment refund", join(__dirname, "..", "app", "api", "payments", "[id]", "refund", "route.ts")],
    ["refunds", join(__dirname, "..", "app", "api", "refunds", "route.ts")],
    ["refund claim", join(__dirname, "..", "app", "api", "refunds", "claim", "route.ts")],
    ["wallet refresh", join(__dirname, "..", "app", "api", "wallet", "refresh", "route.ts")],
    ["wallet prewarm", join(__dirname, "..", "app", "api", "wallets", "prewarm", "route.ts")],
    ["send", join(__dirname, "..", "app", "api", "send", "route.ts")],
    ["send quote", join(__dirname, "..", "app", "api", "send", "quote", "route.ts")],
    ["send crypto", join(__dirname, "..", "app", "api", "send", "crypto", "route.ts")],
    ["send fazer", join(__dirname, "..", "app", "api", "send", "fazer", "route.ts")],
    ["settings", join(__dirname, "..", "app", "api", "settings", "route.ts")],
    ["settings network mode", join(__dirname, "..", "app", "api", "settings", "network-mode", "route.ts")],
    ["profile", join(__dirname, "..", "app", "api", "profile", "route.ts")],
    ["profile privacy", join(__dirname, "..", "app", "api", "profile", "privacy", "route.ts")],
    ["user profile lookup", join(__dirname, "..", "app", "api", "users", "[username]", "route.ts")],
    ["user wallet lookup", join(__dirname, "..", "app", "api", "users", "[username]", "wallet", "route.ts")],
    ["user search", join(__dirname, "..", "app", "api", "users", "search", "route.ts")],
  ] as const;

  it.each(enforced)("%s enforces the server-side lock check", (_label, path) => {
    const src = readFileSync(path, "utf8");
    expect(src).toContain("requireAppLockReadAccess");
  });

  it("recipient resolution stays reachable while locked, since it exposes no user data", () => {
    // The embedded focused-pay wizard must resolve the recipient before any step-up can happen, and
    // its execution is guarded independently - and strictly more strongly - by the mandatory
    // intent-bound passkey/PIN verification. The resolve answer is the platform's own public profile
    // data, never the signed-in user's, so the lock keeps protecting only real user data. The send
    // quote keeps its check on purpose: its answer carries the sender's exact wallet balance, which
    // is precisely what the lock hides, and the wizard already degrades gracefully without it.
    const resolveSrc = readFileSync(join(__dirname, "..", "app", "api", "resolve", "[platform]", "route.ts"), "utf8");
    expect(resolveSrc).not.toContain("requireAppLockReadAccess");
    expect(resolveSrc).toContain("No App Lock check here on purpose");
    // Execution itself never relaxed: the send routes keep their lock check, and the embedded
    // execution path is the intent-bound verification flow, which carries no lock check because
    // every execution requires a fresh passkey assertion or PIN verification bound to the intent.
    const sendSrc = readFileSync(join(__dirname, "..", "app", "api", "send", "route.ts"), "utf8");
    expect(sendSrc).toContain("requireAppLockReadAccess");
    const verifyIntentsSrc = readFileSync(join(__dirname, "..", "app", "api", "verify", "intents", "route.ts"), "utf8");
    expect(verifyIntentsSrc).not.toContain("requireAppLockReadAccess");
  });

  it("the enforcement helper fails closed with 423 and mirrors the gate engagement rule", () => {
    expect(appLockLibSrc).toContain("APP_LOCK_REQUIRED");
    expect(appLockLibSrc).toContain("if (!isAppLockArmed(prefs.enabled, methods)) return null;");
    expect(appLockLibSrc).toContain("evaluateAppLockAccess");
    // Arming is credential-based, exactly like the gate: any PIN, passkey, TOTP or legacy Security
    // Password arms the lock - toggling it off never weakens payment verification, which lives in
    // the independent verify-intent flow.
    expect(appLockLibSrc).toContain("methods.pin || methods.passkey || methods.totp || methods.legacyPassword === true");
  });

  it("extension sync never leaks wallet data while app-locked", () => {
    const syncSrc = readFileSync(join(__dirname, "..", "app", "api", "extension", "sync", "route.ts"), "utf8");
    expect(syncSrc).toContain("evaluateAppLockAccess");
    expect(syncSrc).toContain("const lockArmed = isAppLockArmed(prefs.enabled, lockMethods);");
    expect(syncSrc).toContain("lockArmed && !verdict.unlocked");
  });
});

describe("zero flash and dynamic window on the client", () => {
  it("blocks protected children until the server-verified status resolves", () => {
    expect(gateSrc).toContain('if (serverLockState === "unlocked") return { kind: "unlocked", methods };');
    expect(gateSrc).toContain('if (serverLockState === "locked") return { kind: "locked", methods };');
    expect(gateSrc).toContain('return { kind: "checking" };');
    expect(gateSrc).not.toContain("shouldOptimisticallyUnlockAppLock");
  });

  it("drives idle timers from the server-reported timeout, never a client constant", () => {
    expect(gateSrc).toContain("windowMsRef.current = data.timeoutMinutes * 60_000");
    expect(gateSrc).toContain("windowMsRef.current - (Date.now() - lastActiveRef.current)");
    expect(gateSrc).toContain("isAppLockIdleExpired(lastActiveRef.current, now, windowMsRef.current)");
  });
});
