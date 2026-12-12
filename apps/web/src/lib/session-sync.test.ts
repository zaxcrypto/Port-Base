import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseSessionSyncMessage, SESSION_SYNC_CHANNEL, SESSION_SYNC_PING_KEY } from "./session-sync";

const gateSrc = readFileSync(join(__dirname, "..", "components", "app-lock-gate.tsx"), "utf8");
const sessionSrc = readFileSync(join(__dirname, "..", "components", "session.tsx"), "utf8");
const syncSrc = readFileSync(join(__dirname, "session-sync.ts"), "utf8");
const lockStateSrc = readFileSync(join(__dirname, "app-lock-state.ts"), "utf8");

describe("session-sync message parsing", () => {
  it("parses app-lock, signed-out, and session-refresh messages from objects and strings", () => {
    expect(parseSessionSyncMessage({ type: "signed-out" })).toEqual({ type: "signed-out" });
    expect(parseSessionSyncMessage({ type: "session-refresh" })).toEqual({ type: "session-refresh" });
    expect(parseSessionSyncMessage(JSON.stringify({ type: "app-lock", locked: false, lastActiveAt: 10, updatedAt: 12, userId: "u1" }))).toEqual({
      type: "app-lock",
      locked: false,
      lastActiveAt: 10,
      updatedAt: 12,
      userId: "u1",
    });
  });

  it("rejects malformed messages and never throws", () => {
    expect(parseSessionSyncMessage(null)).toBeNull();
    expect(parseSessionSyncMessage("not json")).toBeNull();
    expect(parseSessionSyncMessage({ type: "app-lock", locked: "yes" })).toBeNull();
    expect(parseSessionSyncMessage({ type: "unknown" })).toBeNull();
    expect(parseSessionSyncMessage(42)).toBeNull();
  });
});

describe("session-sync cross-tab transport wiring", () => {
  it("fans out over BOTH BroadcastChannel(fazer:session-sync) AND a localStorage ping", () => {
    expect(SESSION_SYNC_CHANNEL).toBe("fazer:session-sync");
    expect(syncSrc).toContain('new BroadcastChannel(SESSION_SYNC_CHANNEL)');
    expect(syncSrc).toMatch(/window\.localStorage\.setItem\(\s*SESSION_SYNC_PING_KEY/);
    // The receiver listens on both transports.
    expect(syncSrc).toContain('window.addEventListener("storage", onStorage)');
    expect(SESSION_SYNC_PING_KEY).toBe("fazer:session_sync_ping");
  });

  it("every App Lock shared-state write also fans out on the session-sync channel", () => {
    expect(lockStateSrc).toContain("postSessionSync({");
    expect(lockStateSrc).toContain('type: "app-lock"');
  });

  it("the App Lock gate subscribes to session-sync and only revalidates against the server", () => {
    expect(gateSrc).toContain("subscribeSessionSync");
    expect(gateSrc).toContain("recheckServerUnlock");
    // Honest security model: an unlock broadcast never unlocks by itself - it triggers a server re-check.
    const syncBlock = gateSrc.slice(gateSrc.indexOf("subscribeSessionSync((message)"), gateSrc.indexOf("subscribeSessionSync((message)") + 700);
    expect(syncBlock).toContain('if (message.type !== "app-lock") return;');
    expect(syncBlock).not.toContain('setState({ kind: "unlocked"');
  });

  it("sign-out broadcasts a signed-out notice and other tabs re-read /api/me", () => {
    expect(sessionSrc).toContain('postSessionSync({ type: "signed-out" })');
    expect(sessionSrc).toContain('message.type === "signed-out" || message.type === "session-refresh"');
    expect(sessionSrc).toContain('invalidateSharedFetch("/api/me")');
  });
});

describe("stalled-hydration and stalled-checking watchdogs", () => {
  it("the session provider escalates loading past 4s to an interactive recovery card", () => {
    expect(sessionSrc).toContain("SESSION_HYDRATION_WATCHDOG_MS");
    expect(sessionSrc).toContain("SessionRecoveryCard");
    expect(sessionSrc).toContain("session-hydration-recovery");
    expect(sessionSrc).toContain("handleHydrationRetry");
  });

  it("the App Lock gate escalates a stalled status check past 4s to a recovery card", () => {
    expect(gateSrc).toContain("APP_LOCK_CHECKING_WATCHDOG_MS");
    expect(gateSrc).toContain("app-lock-recovery");
    expect(gateSrc).toContain("SessionRecoveryCard");
    expect(gateSrc).toContain("statusCheckNonce");
  });

  it("the gate's status fetch is hard-aborted so it can never hang forever", () => {
    expect(gateSrc).toContain("AbortSignal.timeout(APP_LOCK_STATUS_FETCH_TIMEOUT_MS)");
  });
});

describe("unlock sheet rAF independence", () => {
  it("the unlock sheet uses the CSS wall-clock keyframe entrance, never a JS-driven off-screen initial state", () => {
    expect(gateSrc).toContain("fazer-sheet-enter");
    expect(gateSrc).not.toContain("motion/react");
    expect(gateSrc).not.toContain('initial={{ y: "100%" }}');
  });
});
