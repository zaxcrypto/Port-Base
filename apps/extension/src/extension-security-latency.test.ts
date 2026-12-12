import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { isIframeHostSenderUrl } from "./sync-store.ts";

const SRC_DIR = dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = resolve(SRC_DIR, "..");

function readExt(relPath: string): string {
  return readFileSync(resolve(EXT_ROOT, relPath), "utf8");
}

describe("Extension API proxy least-privilege sender checks", () => {
  const extBase = "chrome-extension://abcdefghijklmnopabcdefghijklmnop/";

  it("allows only popup.html, panel.html, and float.html on the extension origin", () => {
    assert.equal(isIframeHostSenderUrl(`${extBase}popup.html`, extBase), true);
    assert.equal(isIframeHostSenderUrl(`${extBase}panel.html?view=pay`, extBase), true);
    assert.equal(isIframeHostSenderUrl(`${extBase}float.html#wallet`, extBase), true);
  });

  it("rejects non-host extension pages, foreign extensions, web origins, and invalid URLs", () => {
    assert.equal(isIframeHostSenderUrl(`${extBase}offscreen.html`, extBase), false);
    assert.equal(isIframeHostSenderUrl(`${extBase}mic-permission.html`, extBase), false);
    assert.equal(isIframeHostSenderUrl(`${extBase}background.js`, extBase), false);
    assert.equal(isIframeHostSenderUrl("chrome-extension://zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz/popup.html", extBase), false);
    assert.equal(isIframeHostSenderUrl("https://fazer.pro/popup.html", extBase), false);
    assert.equal(isIframeHostSenderUrl("https://evil.example/popup.html", extBase), false);
    assert.equal(isIframeHostSenderUrl("", extBase), false);
    assert.equal(isIframeHostSenderUrl(null, extBase), false);
    assert.equal(isIframeHostSenderUrl(undefined, extBase), false);
  });

  it("enforces isIframeHostSenderUrl for FAZER_API_PROXY_REQUEST and sender.id check in background.ts", () => {
    const bg = readExt("src/background.ts");
    assert.match(bg, /sender\.id !== chrome\.runtime\.id/);
    assert.match(bg, /if \(type === FAZER_API_PROXY_REQUEST\)\s*\{\s*const fromIframeHost = isIframeHostSenderUrl\(sender\.url, chrome\.runtime\.getURL\(""\)\);/);
  });
});

describe("Extension WebAuthn delegation and message origin boundaries", () => {
  it("delegates publickey-credentials-get and publickey-credentials-create in all extension hosts", () => {
    for (const relPath of ["public/popup.html", "public/panel.html", "public/float.html", "src/pay-modal.ts"]) {
      const content = readExt(relPath);
      assert.match(content, /publickey-credentials-get/, `${relPath} must allow WebAuthn assertion`);
      assert.match(content, /publickey-credentials-create/, `${relPath} must allow WebAuthn registration`);
    }
  });

  it("validates event.origin and event.source in iframe message listeners", () => {
    for (const relPath of ["src/iframe-bridge.ts", "src/settings-bridge.ts"]) {
      const content = readExt(relPath);
      assert.match(content, /event\.origin !== (?:webOrigin|expectedOrigin)/, `${relPath} must reject untrusted postMessage origins`);
      assert.match(content, /event\.source !== frame\.contentWindow/, `${relPath} must validate iframe event.source`);
    }
    for (const relPath of ["src/popup.ts", "src/panel.ts", "src/float.ts"]) {
      const content = readExt(relPath);
      assert.match(content, /connectUnifiedIframeBridge\(frame, WEB_ORIGIN\)/, `${relPath} must wire unified iframe bridge with WEB_ORIGIN`);
      assert.match(content, /connectSettings\(frame, WEB_ORIGIN\)/, `${relPath} must wire settings bridge with WEB_ORIGIN`);
    }
    const payModal = readExt("src/pay-modal.ts");
    assert.match(payModal, /event\.origin !== extensionOrigin/);
    assert.match(payModal, /event\.source !== frame\.contentWindow/);
  });
});

describe("Extension startup latency optimizations", () => {
  it("parallelizes local sync and session open-request storage reads in panel.ts", () => {
    const panel = readExt("src/panel.ts");
    assert.match(
      panel,
      /Promise\.all\(\[\s*chrome\.storage\.local\.get\(SYNC_KEY\),\s*chrome\.storage\.session\.get\(\[OPEN_KEY, OPEN_CONSUMED_KEY\]\),?\s*\]\)/,
    );
  });

  it("never probes the active tab for a profile when the side panel opens", () => {
    // Regression guard for the auto-pay jump: opening the panel used to ask the content script
    // which profile was on screen and jump straight into paying them, firing profile API fetches
    // nobody asked for. Bare opens must land on the wallet, always.
    const panel = readExt("src/panel.ts");
    assert.equal(panel.includes("profileBeside"), false, "panel.ts must not probe the tab profile");
    assert.equal(panel.includes("WHICH_PROFILE"), false, "panel.ts must not send WHICH_PROFILE");
    assert.match(panel, /show\(\{ view: "wallet" \}\)/);
  });

  it("consumes open requests by watermark so reopening never replays a spent press", () => {
    const panel = readExt("src/panel.ts");
    assert.match(panel, /OPEN_CONSUMED_KEY/);
    assert.match(panel, /isUnconsumedOpenRequest\(request, Date\.now\(\), consumedAt\)/);
    const messages = readExt("src/messages.ts");
    assert.match(messages, /export function isUnconsumedOpenRequest/);
  });

  it("parallelizes sync storage and window ID pre-fetch in popup.ts", () => {
    const popup = readExt("src/popup.ts");
    assert.match(
      popup,
      /Promise\.all\(\[\s*chrome\.storage\.local\.get\(SYNC_KEY\),\s*chrome\.windows\.getCurrent\(\)\.catch\(\(\) => null\),?\s*\]\)/,
    );
  });
});

describe("Extension Side Panel open preserves Chromium user gesture", () => {
  it("declares sidePanel permission and panel.html default_path in manifest.json", () => {
    const manifest = JSON.parse(readExt("public/manifest.json")) as {
      permissions?: string[];
      side_panel?: { default_path?: string };
    };
    assert.ok(manifest.permissions?.includes("sidePanel"));
    assert.equal(manifest.side_panel?.default_path, "panel.html");
  });

  it("opens Side Panel synchronously in popup.ts and closes only after open() resolves", () => {
    const popup = readExt("src/popup.ts");
    assert.ok(popup.includes(".open({ windowId: currentWindowId })"));
    assert.ok(popup.includes(".then(() => window.close())"));
    assert.ok(!popup.includes("setTimeout(() => window.close()"));
  });

  it("calls chrome.sidePanel.open before awaiting setOptions in background.ts", () => {
    const bg = readExt("src/background.ts");
    const fn = bg.slice(
      bg.indexOf("async function openSidePanelForWindow"),
      bg.indexOf("async function handleToolbarActionClick"),
    );
    const openIdx = fn.indexOf("chrome.sidePanel.open({ windowId })");
    const setOptionsIdx = fn.indexOf("chrome.sidePanel.setOptions({ enabled: true })");
    assert.ok(openIdx > -1 && setOptionsIdx > -1);
    assert.ok(openIdx < setOptionsIdx, "sidePanel.open must start synchronously before setOptions await");
  });

  it("keeps frame-reveal fallback bounded at 7.5s to prevent premature double-splash cuts", () => {
    const reveal = readExt("src/frame-reveal.ts");
    assert.ok(reveal.includes("const FALLBACK_MS = 7_500;"));
  });

  it("renders crisp flat alert/refund icons on the orb notification pill with zero neon glow", () => {
    const orb = readExt("src/orb-notifications.ts");
    assert.ok(!orb.includes("box-shadow: 0 2px 8px rgba(220, 38, 38"));
    assert.ok(!orb.includes("box-shadow: 0 2px 8px rgba(22, 163, 74"));
  });
});

describe("Extension background polling storm prevention", () => {
  it("is open-only: no periodic alarm, no worker-start or wake-triggered sync, only live-call fast path and forced actions", () => {
    const bg = readExt("src/background.ts");
    // No periodic work may exist: the 5 minute MV3 alarm is gone and any copy persisted by an
    // older build is cleared at worker start and on install/startup.
    assert.ok(!bg.includes("chrome.alarms.create"), "no periodic alarm may be created");
    assert.ok(!bg.includes("periodInMinutes"), "no periodInMinutes schedule may remain");
    assert.ok(bg.includes("chrome.alarms?.clear(ORB_POLL_ALARM)"), "stale persisted alarms are cleared");
    assert.ok(!bg.includes("chrome.alarms?.onAlarm"), "no alarm-driven poll handler may remain");

    // Worker lifecycle events must not trigger any poll.
    for (const marker of ["chrome.runtime.onInstalled?.addListener", "chrome.runtime.onStartup?.addListener"]) {
      const start = bg.indexOf(marker);
      assert.ok(start > -1, `${marker} exists`);
      const body = bg.slice(start, bg.indexOf("});", start));
      assert.ok(!body.includes(".poll("), `${marker} triggers no poll`);
      assert.ok(body.includes("chrome.alarms?.clear(ORB_POLL_ALARM)"), `${marker} also drops stale alarms`);
    }

    // The boot block rehydrates push + presence but never ticks a poll itself.
    const bootStart = bg.indexOf("void unifiedReady.then(async () => {");
    const bootBody = bg.slice(bootStart, bootStart + 1200);
    assert.ok(!bootBody.includes("runPollLoopTick"), "worker boot does not poll");
    assert.ok(bootBody.includes("ensureStoredExtensionPushWhenUnlocked()"), "push subscription repair stays");
    assert.ok(bootBody.includes("schedulePollLoop()"), "live-call loop scheduling stays");

    // The poll loop is the live-call fast path only: it cannot reach the server while idle.
    const tickStart = bg.indexOf("function runPollLoopTick()");
    const tickBody = bg.slice(tickStart, bg.indexOf("\n}", tickStart));
    assert.ok(tickBody.includes("if (!liveCallFastPathActive()) return;"), "the tick is live-call bound");
    assert.ok(!tickBody.includes("syncUnifiedFromServer"), "the tick never syncs unified state");

    // Tab switches, window focus and idle resume carry no sync of their own.
    const tabActStart = bg.indexOf("chrome.tabs?.onActivated.addListener");
    const tabActBody = bg.slice(tabActStart, bg.indexOf("});", tabActStart));
    assert.ok(!tabActBody.includes("runCoalescedWakeSync"), "tab activation never syncs");
    assert.ok(tabActBody.includes("CALL_STATE_MESSAGE"), "the call island refresh stays");
    const focusStart = bg.indexOf("chrome.windows?.onFocusChanged.addListener");
    const focusBody = bg.slice(focusStart, bg.indexOf("});", focusStart) + 3);
    assert.ok(!focusBody.includes("runCoalescedWakeSync"), "window focus never syncs");
    assert.ok(focusBody.includes("liveCallFastPathActive()"), "live-call focus bursts stay");
    assert.ok(!bg.includes("chrome.idle?.onStateChanged"), "no idle-resume wake sync");

    // The storage sync hint may only force a sync on a real auth/network-mode transition.
    const hintStart = bg.indexOf("const authOrModeChanged");
    assert.ok(hintStart > -1, "the sync-hint branch exists");
    const hintBody = bg.slice(hintStart, hintStart + 700);
    assert.ok(hintBody.includes("runCoalescedWakeSync({ force: true })"), "explicit transitions still force a sync");
    assert.ok(!hintBody.includes("runCoalescedWakeSync()"), "a no-change hint never syncs");
  });

  it("keeps the open-trigger path: FAZER_UNIFIED_GET syncs once via single flight with refusal backoff", () => {
    const bg = readExt("src/background.ts");
    // Opening a UI page still lands in the one-shot sync handler.
    const getStart = bg.indexOf("if (type === FAZER_UNIFIED_GET)");
    assert.ok(getStart > -1, "the FAZER_UNIFIED_GET handler exists");
    const getBody = bg.slice(getStart, getStart + 1400);
    assert.ok(getBody.includes("syncUnifiedFromServer()"), "an extension page open pulls one sync");
    // The sync itself stays single-flighted with stop-on-refusal semantics (no retry loops).
    const syncStart = bg.indexOf("async function syncUnifiedFromServer(");
    const syncBody = bg.slice(syncStart, bg.indexOf("if (type === FAZER_UNIFIED_GET)"));
    assert.ok(syncBody.includes("unifiedSingleFlight.run("), "syncs share one in-flight request");
    assert.ok(syncBody.includes("res.status === 429 || res.status >= 500"), "429/5xx backoff stays");
    assert.ok(syncBody.includes("if (!res.ok)"), "401/423 return without retry");
    // The iframe ready message drives exactly one FAZER_UNIFIED_GET per mount.
    const bridge = readExt("src/iframe-bridge.ts");
    const readyIdx = bridge.indexOf("data.type === FAZER_IFRAME_READY");
    assert.ok(readyIdx > -1, "the iframe ready branch exists");
    assert.ok(bridge.slice(readyIdx, readyIdx + 500).includes("fetchAndPush(true)"), "ready triggers the forced push");
    const fetchStart = bridge.indexOf("const fetchAndPush = ");
    const fetchBody = bridge.slice(fetchStart, bridge.indexOf("};", fetchStart));
    assert.ok(fetchBody.includes("sendRuntimeMessage({ type: FAZER_UNIFIED_GET })"), "the push goes through FAZER_UNIFIED_GET");
    assert.equal(
      bridge.split("sendRuntimeMessage({ type: FAZER_UNIFIED_GET })").length - 1,
      1,
      "exactly one unified fetch is sent per ready message",
    );
    assert.ok(bridge.includes("ORB_POLL_NOW_MESSAGE"), "the same open performs the one-shot orb poll");
  });
});

describe("Unlock fan-out guards (L1/L2)", () => {
  const authedUnlocked = {
    auth: { authenticated: true, userId: "u", handle: null, email: null, checkedAt: null },
    appLock: { locked: false, lockedAt: null, updatedAt: 0 },
    networkMode: "mainnet" as const,
  };

  it("shouldForceSyncOnPatch returns false for same-value lifecycle patches", async () => {
    const { shouldForceSyncOnPatch } = await import("./sync-store.ts");
    // Focus/visibility pushes resend the same auth/lock/mode on every event.
    assert.equal(shouldForceSyncOnPatch(authedUnlocked, { auth: { authenticated: true }, appLock: { locked: false }, networkMode: "mainnet" }), false);
    assert.equal(shouldForceSyncOnPatch(authedUnlocked, {}), false);
  });

  it("shouldForceSyncOnPatch returns true on real sign-in and unlock edges", async () => {
    const { shouldForceSyncOnPatch } = await import("./sync-store.ts");
    // Mode edges are judged on the post-commit diff by the caller, so a patch alone - even one
    // carrying a mode - never forces a sync here.
    assert.equal(shouldForceSyncOnPatch(authedUnlocked, { networkMode: "testnet" }), false);
    const signedOut = { ...authedUnlocked, auth: { ...authedUnlocked.auth, authenticated: false } };
    assert.equal(shouldForceSyncOnPatch(signedOut, { auth: { authenticated: true } }), true);
    const locked = { ...authedUnlocked, appLock: { ...authedUnlocked.appLock, locked: true } };
    assert.equal(shouldForceSyncOnPatch(locked, { appLock: { locked: false } }), true);
  });

  it("shouldForceSyncOnPatch returns false when the patch leaves the session unusable", async () => {
    const { shouldForceSyncOnPatch } = await import("./sync-store.ts");
    const signedOut = { ...authedUnlocked, auth: { ...authedUnlocked.auth, authenticated: false } };
    // Signed-out mode switches never reach the wallet API.
    assert.equal(shouldForceSyncOnPatch(signedOut, { networkMode: "testnet" }), false);
    // Unlocking while authenticated still syncs; mode fields on the patch no longer count.
    const locked = { ...authedUnlocked, appLock: { ...authedUnlocked.appLock, locked: true } };
    assert.equal(shouldForceSyncOnPatch(locked, { appLock: { locked: false }, networkMode: "testnet" }), true);
    assert.equal(shouldForceSyncOnPatch(locked, { networkMode: "testnet" }), false);
  });

  it("background FAZER_UNIFIED_PATCH gates the forced sync on shouldForceSyncOnPatch", () => {
    const bg = readExt("src/background.ts");
    assert.match(bg, /shouldForceSyncOnPatch\(stateBeforePatch, patch\)/);
    // The old unconditional `patch.networkMode && authenticated` force path must be gone.
    assert.doesNotMatch(bg, /patch\.networkMode && state\.auth\.authenticated/);
  });

  it("fazer-sync forwards notification events at most once per 10s gap", () => {
    const src = readExt("src/fazer-sync.ts");
    assert.match(src, /ORB_POLL_FORWARD_MIN_GAP_MS\s*=\s*10_?000/);
    assert.match(src, /lastOrbPollForwardAt/);
    assert.match(src, /now - lastOrbPollForwardAt < ORB_POLL_FORWARD_MIN_GAP_MS/);
  });
});
