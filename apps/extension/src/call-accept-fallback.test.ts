import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { asCallIslandState, micPermissionHelperSurface } from "./call-sync.ts";
import { callIslandStatusText } from "./orb-notifications.ts";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

describe("silent call accept never steals focus and survives App Lock", () => {
  it("the background worker falls through tabs that report a locked App Lock gate", () => {
    const bg = read("./background.ts");
    const acceptRegion = bg.slice(bg.indexOf("async function acceptCallSilently"), bg.indexOf("chrome.runtime.onMessage.addListener"));
    // A locked or unhandled tab must not count as accepted: the loop falls through to the offscreen owner.
    assert.ok(acceptRegion.includes("response.handled === false"), "locked responses must fall through");
    assert.ok(acceptRegion.includes("OFFSCREEN_START_CALL_MESSAGE"), "the fallback starts the offscreen call");
    assert.ok(acceptRegion.includes("setOffscreenCallOwner(callId)"), "the fallback reserves offscreen ownership");
    assert.equal(acceptRegion.includes("chrome.tabs.create"), false, "silent accept never opens a fallback tab");
    assert.ok(!acceptRegion.includes("focused: true"), "no focus stealing in the accept path");
    assert.ok(!acceptRegion.includes("active: true"), "no tab activation in the accept path");
  });

  it("fazer-sync refuses to dispatch into a locked app and reports it", () => {
    const sync = read("./fazer-sync.ts");
    assert.ok(sync.includes('data-testid="app-lock-gate"'));
    assert.ok(sync.includes("handled: false, locked: true"));
  });

  it("the web session layer bypasses the App Lock gate for the /call host", () => {
    const session = readFileSync(new URL("../../../apps/web/src/components/session.tsx", import.meta.url), "utf8");
    const gate = session.slice(session.indexOf("function RouteAppLockGate"), session.indexOf("/**\n * Loads the session"));
    assert.ok(gate.includes("isExactAppLockExemptPath(pathname)"), "/call must bypass the App Lock gate");
    const lockState = readFileSync(new URL("../../../apps/web/src/lib/app-lock-state.ts", import.meta.url), "utf8");
    assert.ok(
      lockState.includes('pathname === "/call" || pathname === "/call/mic-permission"'),
      "the exact exemption must cover /call and /call/mic-permission only",
    );
  });

  it("sw.js accepts calls silently - never focuses or navigates for call payloads", () => {
    const sw = readFileSync(new URL("../../../apps/web/public/sw.js", import.meta.url), "utf8");
    const fn = sw.slice(sw.indexOf("async function focusOrOpenFazer"), sw.indexOf('self.addEventListener("notificationclick"'));
    const callBranch = fn.slice(fn.indexOf('payload.kind === "call"'), fn.indexOf("if (payload.url)"));
    assert.ok(!callBranch.includes(".focus()"), "call accepts must never focus a tab");
    assert.ok(callBranch.includes("CALL_ACTION"), "call accepts still relay ACCEPT silently");
    // The no-client fallback lands on the lightweight /call host, never the /chat PIN gate.
    assert.ok(!fn.includes('url.pathname = "/chat"'), "fallback must open /call, not /chat");
    assert.ok(fn.includes('url.pathname = "/call"'));
  });

  it("the mic-needed state round-trips through the island state guard", () => {
    const state = asCallIslandState({
      callId: "c1",
      phase: "connecting",
      peerName: "dev",
      peerHandle: "dev",
      peerAvatar: null,
      startedAtMs: null,
      muted: false,
      micNeeded: true,
    });
    assert.equal(state?.micNeeded, true);
    const withError = asCallIslandState({
      callId: "c1",
      phase: "incoming",
      peerName: "dev",
      peerHandle: "dev",
      peerAvatar: null,
      startedAtMs: null,
      muted: false,
      errorLabel: "Microphone permission required",
    });
    assert.equal(withError?.errorLabel, "Microphone permission required");
    const without = asCallIslandState({
      callId: "c1",
      phase: "connecting",
      peerName: "dev",
      peerHandle: "dev",
      peerAvatar: null,
      startedAtMs: null,
      muted: false,
    });
    assert.equal(without?.micNeeded, undefined);
  });

  it("the live pill never surfaces Allow mic and mic taps open only the permission helper", () => {
    const incoming = { phase: "incoming" as const, startedAtMs: null, micNeeded: true };
    const connecting = { phase: "connecting" as const, startedAtMs: null, micNeeded: true };
    const outgoing = { phase: "outgoing" as const, startedAtMs: null, micNeeded: true };
    const active = { phase: "active" as const, startedAtMs: 9_000, micNeeded: true };
    assert.equal(callIslandStatusText(incoming, 10_000), "Incoming call");
    assert.equal(callIslandStatusText(connecting, 10_000), "Connecting...");
    assert.equal(callIslandStatusText(outgoing, 10_000), "Calling...");
    assert.equal(callIslandStatusText(active, 10_000), "00:01");

    const pill = read("./orb-notifications.ts");
    assert.equal(pill.includes('return "Allow mic"'), false);
    assert.ok(pill.includes("liveMicNeeded"));
    assert.ok(pill.includes("type: ORB_OPEN_MIC_PERMISSION_MESSAGE, callId: liveCallId"));
    const content = read("./content.ts");
    assert.ok(content.includes("onOpenMicPermission: (message) =>"));
    assert.ok(content.includes("sendRuntimeMessage(message)"));
    assert.equal(pill.includes('type: ORB_OPEN_URL_MESSAGE, url: "/call"'), false);
    const bg = read("./background.ts");
    assert.ok(bg.includes("async function openWebMicPermissionHelper"), "website-owned mic recovery keeps the website helper");
    assert.ok(bg.includes('new URL("/call/mic-permission", WEB_ORIGIN)'), "the website helper keeps the direct web route available");
    assert.ok(bg.includes("void openWebMicPermissionHelper(callId)"), "mic-needed pill taps use the website permission helper");
    assert.ok(bg.includes('state === "granted" && fromWebHelper'), "website grants are handled separately from extension pending accepts");
    assert.ok(bg.includes('state === "granted" && fromExtensionHelper'), "only extension helper grants can resume an extension pending accept");
  });

  it("the extension mic permission page uses a normal tab and silent accept stays silent when access is granted", () => {
    const bg = read("./background.ts");
    const helperRegion = bg.slice(bg.indexOf("async function openMicPermissionHelper"), bg.indexOf("/**\n * Silent accept"));
    assert.ok(helperRegion.includes('chrome.runtime.getURL("mic-permission.html")'));
    assert.equal(helperRegion.includes('"/call/mic-permission"'), false);
    assert.ok(helperRegion.includes("chrome.tabs.create({ url, active: true })"));
    assert.equal(helperRegion.includes('type: "popup"'), false);
    const html = read("./mic-permission.html");
    assert.ok(html.includes('<script src="mic-permission.js"></script>'));
    assert.ok(html.includes("chrome://settings/content/microphone"));

    const acceptRegion = bg.slice(bg.indexOf("async function acceptCallSilently"), bg.indexOf("chrome.runtime.onMessage.addListener"));
    assert.ok(!acceptRegion.includes("queryExtensionMicPermission"), "offscreen permission queries are unreliable and must not gate silent accept");
    assert.ok(acceptRegion.includes("EXTENSION_MIC_PERMISSION_STORAGE_KEY"), "the durable helper-written grant hint gates silent accept");
    assert.ok(acceptRegion.includes('lastOffscreenStartFailure === "mic"'), "a revoked stored grant falls back to the visible helper after offscreen mic failure");
    assert.ok(acceptRegion.includes('effectiveMic !== "granted"'), "the helper opens only for missing mic access");
    assert.ok(acceptRegion.includes("OFFSCREEN_START_CALL_MESSAGE"), "granted access starts offscreen WebRTC");
    assert.ok(acceptRegion.includes('sendCallEndedToOrbTabs(callId, { preserveLiveCall: true })'), "ringing dismissal preserves the connecting live pill");
    assert.equal(acceptRegion.includes("chrome.tabs.create"), false, "silent accept itself never activates or creates a tab");

    const content = read("./content.ts");
    assert.ok(content.includes('preserveLiveCall?: unknown'), "content understands ring-only dismissal");
    assert.ok(content.includes('preserveLiveCall !== true'), "terminal dismissal still clears the live pill");
  });

  it("both prompt and denied use a normal extension helper tab and Check again invokes getUserMedia", () => {
    assert.equal(micPermissionHelperSurface("denied"), "tab");
    assert.equal(micPermissionHelperSurface("prompt"), "tab");
    assert.equal(micPermissionHelperSurface(null), "tab");
    const bg = read("./background.ts");
    const helperRegion = bg.slice(bg.indexOf("async function openMicPermissionHelper"), bg.indexOf("/**\n * Silent accept"));
    assert.ok(helperRegion.includes("chrome.tabs.create({ url, active: true })"), "helper opens a normal active tab");
    assert.equal(helperRegion.includes("const width = 420"), false, "420x280 popup must be removed");
    assert.equal(helperRegion.includes("const height = 280"), false, "420x280 popup must be removed");
    assert.equal(helperRegion.includes('type: "popup"'), false, "helper must not open a popup window");
    assert.ok(bg.includes('PENDING_MIC_ACCEPT_SESSION_KEY = "fazer.pendingMicAccept.v1"'), "pending accept survives an MV3 worker restart while the helper is open");
    assert.ok(bg.includes("await setPendingMicAccept"), "the pending accept write completes before the helper can outlive the worker");
    assert.ok(bg.includes("await clearPendingMicAccept"), "grant and terminal cleanup persist exactly-once pending removal");
    assert.ok(bg.includes("await pendingMicAcceptReady"), "helper grant messages rehydrate pending accept before resume-or-ignore logic");
    assert.ok(bg.includes("restorePendingMicAcceptRing"), "worker restart and premature close share the same ring restoration path");
    assert.ok(bg.includes("priorRingStartedAtMs"), "abandoning the helper restores the original ring instead of restarting its TTL");
    const content = read("./content.ts");
    assert.ok(content.includes("ringStartedAtMs"), "the orb accept message carries the original incoming ring timestamp");
    assert.ok(bg.includes("restoredRingStartedAtMs"), "the restored incoming broadcast carries that original timestamp to every tab");
    const page = read("./mic-permission.ts");
    assert.ok(page.includes('state === "denied"'));
    assert.ok(page.includes('button.textContent = "Checking..."'), "clicking button must show Checking... feedback");
    assert.ok(page.includes("status.onchange"));
    assert.ok(page.includes('if (state === "prompt") void grantAndContinue()'), "helper requests microphone immediately when in prompt state");
    assert.ok(page.includes("grantAndContinue()"), "button click calls getUserMedia via grantAndContinue");
    assert.ok(page.includes("grantInFlight"), "automatic and manual grant attempts cannot duplicate the resume");
    assert.ok(page.includes("track.stop()"), "the helper stops the temporary grant-probe microphone tracks");
    assert.ok(page.includes('await chrome.runtime.sendMessage'), "the helper waits for the worker acknowledgement before closing");
    assert.ok(page.includes("grantedPublished = false"), "a failed message send can be retried instead of consuming the one resume");
  });

  it("fazer-sync checks microphone permission before dispatching Accept", () => {
    const sync = read("./fazer-sync.ts");
    assert.ok(sync.includes("navigator.permissions.query"));
    assert.ok(sync.includes('"microphone" as PermissionName'));
    assert.ok(sync.includes("CALL_MIC_PERMISSION_MESSAGE"));
    assert.ok(sync.includes("needsMicPermission: true"));
  });
});

describe("call state survives worker restarts and action clicks stay isolated", () => {
  it("persists the live call island in chrome.storage.session and restores it for late tabs", () => {
    const bg = read("./background.ts");
    assert.ok(bg.includes('ACTIVE_CALL_SESSION_KEY = "fazerActiveCallIsland"'));
    assert.ok(bg.includes("chrome.storage.session"));
    assert.ok(bg.includes("persistActiveCallState()"));
    assert.ok(bg.includes("CALL_STATE_QUERY_MESSAGE"));
    assert.ok(bg.includes("fallbackUpdatedAt > endedAt"), "a newer ring must not be hidden by an older terminal tombstone");
  });

  it("fazer-sync mirrors the web reload snapshot into chrome.storage.session", () => {
    const sync = read("./fazer-sync.ts");
    assert.ok(sync.includes("CALL_REHYDRATION_EVENT"));
    assert.ok(sync.includes("CALL_REHYDRATION_SESSION_KEY"));
    assert.ok(sync.includes("writeSessionStorage"));
    const context = read("./extension-context.ts");
    assert.ok(context.includes("chrome.storage.session"));
  });

  it("incoming-call actions prevent default, stop propagation, and never invoke handleNotifyOpen", () => {
    const pill = read("./orb-notifications.ts");
    const content = read("./content.ts");
    const acceptRegion = pill.slice(pill.indexOf('acceptButton.addEventListener("click"'), pill.indexOf('muteButton.addEventListener("click"'));
    assert.ok(acceptRegion.includes("event.preventDefault()"));
    assert.ok(acceptRegion.includes("event.stopPropagation()"));
    assert.ok(!acceptRegion.includes("onOpen"));
    assert.ok(pill.includes("event.composedPath"));
    assert.ok(pill.includes("event.target !== pill"));
    assert.ok(content.includes("onAcceptCall: (callId) => handleNotifyAcceptCall(callId)"));
    assert.ok(!content.includes("onAcceptCall: (callId) => handleNotifyOpen"));
  });
});

describe("accept failure recovery and server-verified ring expiry", () => {
  it("background maps offscreen accept failures to actionable pill labels", () => {
    const bg = read("./background.ts");
    assert.ok(bg.includes('if (reason === "mic") return "Microphone permission required"'));
    assert.ok(bg.includes('if (reason === "key_missing") return "Unlock chat to answer"'));
    assert.ok(bg.includes('return "Connection failed"'));
    assert.ok(bg.includes("errorLabel: offscreenAcceptFailureLabel(lastOffscreenStartFailure)"));
    assert.ok(bg.includes('lastOffscreenStartFailure === "key_missing"'));
    assert.ok(bg.includes("openChatAnswerSurface(callId)"));
    assert.ok(bg.includes('url.searchParams.set("answerCall", callId)'));
  });

  it("ring expiry checks the authoritative active-call route before marking declined", () => {
    const bg = read("./background.ts");
    assert.ok(bg.includes("ringExpiryCheckInFlight"));
    assert.ok(bg.includes("await activeCallPoller.pollFresh()"));
    assert.ok(bg.includes('current.phase !== "incoming" && current.phase !== "outgoing"'));
    assert.ok(bg.includes("syncLiveCall"));
    assert.ok(read("./active-call-poller.ts").includes("asActiveCallLiveIslandState"));
  });

  it("extension mic permission helper follows FDS curved logo and frosted glass button rules", () => {
    const html = read("./mic-permission.html");
    const ts = read("./mic-permission.ts");
    assert.ok(html.includes("border-radius: 14px;"), "official 3D logo must use curved squircle corners");
    assert.ok(html.includes("border-radius: 28px;"), "surface card must use FDS rounded-[28px]");
    assert.ok(html.includes("--btn-bg"), "buttons must use frosted glassmorphism surface tokens");
    assert.ok(!html.includes("--button: #111318"), "must never hardcode pitch-black buttons on light porcelain theme");
    assert.ok(ts.includes("applyBrandVars"), "syncs active Fazer palette ring token");
  });
});
