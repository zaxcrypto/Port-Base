/**
 * Batch 2B orb trust-boundary hardening: genuine-gesture acceptance, host-tamper detection,
 * and the worker-side control gates. Pure logic is driven directly; wiring is asserted at source.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createAcceptGestureTracker, isGenuineEvent } from "./orb-gesture.ts";
import { inspectOrbHost, type HostComputedSnapshot } from "./orb-tamper-watch.ts";

function read(name: string): string {
  return readFileSync(new URL(name, import.meta.url), "utf8");
}

test("isGenuineEvent admits only browser-stamped input", () => {
  assert.equal(isGenuineEvent({ isTrusted: true }), true);
  assert.equal(isGenuineEvent({ isTrusted: false }), false);
  assert.equal(isGenuineEvent({}), false);
});

test("accept gesture arms only on a trusted down-then-up inside the button within the window", () => {
  const rect = { left: 100, top: 100, width: 28, height: 28 };
  const tracker = createAcceptGestureTracker();

  // A full genuine press arms the button.
  tracker.notePointerDown({ x: 110, y: 110 }, 1000);
  tracker.notePointerUp({ x: 112, y: 111 }, rect, 1050);
  assert.equal(tracker.isArmed(1051), true);
  assert.equal(tracker.isArmed(1050 + 600), true, "arming survives the click moment");
  assert.equal(tracker.isArmed(1050 + 601), false, "arming expires quickly so stale gestures cannot be replayed");

  // Press that begins outside and slides in: the moving-clickjack shape never arms.
  tracker.reset();
  tracker.notePointerDown({ x: 10, y: 10 }, 2000);
  tracker.notePointerUp({ x: 110, y: 110 }, rect, 2050);
  assert.equal(tracker.isArmed(2051), false);

  // Press that lands outside: no arm.
  tracker.reset();
  tracker.notePointerDown({ x: 110, y: 110 }, 3000);
  tracker.notePointerUp({ x: 500, y: 500 }, rect, 3050);
  assert.equal(tracker.isArmed(3051), false);

  // Slow unnatural press beyond the human window: no arm.
  tracker.reset();
  tracker.notePointerDown({ x: 110, y: 110 }, 4000);
  tracker.notePointerUp({ x: 110, y: 110 }, rect, 4000 + 1600);
  assert.equal(tracker.isArmed(4000 + 1601), false);

  // Pointerup with no preceding down: no arm.
  tracker.reset();
  tracker.notePointerUp({ x: 110, y: 110 }, rect, 6000);
  assert.equal(tracker.isArmed(6001), false);

  // Keyboard activation arms through its own genuine path.
  tracker.reset();
  tracker.noteTrustedKeyDown(7000);
  assert.equal(tracker.isArmed(7001), true);
});

function cleanSnapshot(overrides: Partial<HostComputedSnapshot> = {}): HostComputedSnapshot {
  return {
    connected: true,
    display: "block",
    visibility: "visible",
    opacity: "1",
    transform: "none",
    filter: "none",
    clipPath: "none",
    pointerEvents: "auto",
    position: "fixed",
    zIndex: "2147483646",
    ...overrides,
  };
}

const walletExpectation = { expectVisible: true, zIndexes: ["0", "2147483646"] as const };

test("tamper inspection passes a clean wallet host but catches every invisible-clickable primitive", () => {
  assert.equal(inspectOrbHost(cleanSnapshot(), walletExpectation).tampered, false);
  assert.equal(inspectOrbHost(cleanSnapshot({ zIndex: "0" }), walletExpectation).tampered, false);

  // The clickjacking primitive itself: invisible yet clickable.
  assert.equal(inspectOrbHost(cleanSnapshot({ opacity: "0" }), walletExpectation).tampered, true);
  assert.equal(inspectOrbHost(cleanSnapshot({ opacity: "0.4" }), walletExpectation).tampered, true);
  assert.equal(inspectOrbHost(cleanSnapshot({ filter: "opacity(0)" }), walletExpectation).tampered, true);
  assert.equal(inspectOrbHost(cleanSnapshot({ clipPath: "inset(100%)" }), walletExpectation).tampered, true);
  // Integrity: hidden, moved, scaled, unclickable or detached hosts are never the trusted orb.
  assert.equal(inspectOrbHost(cleanSnapshot({ visibility: "hidden" }), walletExpectation).tampered, true);
  assert.equal(inspectOrbHost(cleanSnapshot({ display: "none" }), walletExpectation).tampered, true);
  assert.equal(inspectOrbHost(cleanSnapshot({ transform: "matrix(1, 0, 0, 1, -500, 0)" }), walletExpectation).tampered, true);
  assert.equal(inspectOrbHost(cleanSnapshot({ pointerEvents: "none" }), walletExpectation).tampered, true);
  assert.equal(inspectOrbHost(cleanSnapshot({ position: "absolute" }), walletExpectation).tampered, true);
  assert.equal(inspectOrbHost(cleanSnapshot({ zIndex: "-1" }), walletExpectation).tampered, true);
  assert.equal(inspectOrbHost(cleanSnapshot({ connected: false }), walletExpectation).tampered, true);
});

test("tamper inspection respects per-host design: notify passes clicks through, hidden hosts skip", () => {
  const notifyExpectation = { expectVisible: true, expectPointerEventsNone: true, zIndexes: ["2147483647"] as const };
  assert.equal(
    inspectOrbHost(cleanSnapshot({ pointerEvents: "none", zIndex: "2147483647" }), notifyExpectation).tampered,
    false,
    "the notify portal intentionally passes clicks through except on its rows",
  );
  assert.equal(
    inspectOrbHost(cleanSnapshot({ pointerEvents: "auto", zIndex: "2147483647" }), notifyExpectation).tampered,
    true,
    "a click-swallowing portal host is itself manipulation",
  );
  // Hosts that are not supposed to be visible right now (user hid the orb) are never a false positive.
  assert.equal(
    inspectOrbHost(cleanSnapshot({ connected: false }), { expectVisible: false, zIndexes: [] }).tampered,
    false,
  );
});

test("worker gates orb accept and mic permission behind trust, rate limit, and a ringing call", () => {
  const source = read("./background.ts");
  const acceptSection = source.slice(source.indexOf("type === ORB_ACCEPT_CALL_MESSAGE"), source.indexOf("type === ORB_ACCEPT_CALL_MESSAGE") + 1600);
  assert.ok(acceptSection.includes("orbControlSenderAllowed(sender)"), "accept requires a trusted, non-rate-limited sender");
  assert.ok(
    acceptSection.includes('activeCallState?.callId !== callId || activeCallState.phase !== "incoming"'),
    "accept requires the worker itself to hold a ringing incoming call with the exact id",
  );

  const micSection = source.slice(source.indexOf("type === ORB_OPEN_MIC_PERMISSION_MESSAGE"), source.indexOf("type === ORB_OPEN_MIC_PERMISSION_MESSAGE") + 1300);
  assert.ok(micSection.includes("orbControlSenderAllowed(sender)"), "the mic helper requires a trusted sender");
  assert.ok(micSection.includes("activeCallState?.callId !== callId"), "the mic helper opens only for the tracked call");

  const actionSection = source.slice(source.indexOf("type === CALL_ACTION_MESSAGE && isCallActionMessage(message)"), source.indexOf("type === CALL_ACTION_MESSAGE && isCallActionMessage(message)") + 1800);
  assert.ok(actionSection.includes("orbControlSenderAllowed(sender)"), "call actions require a trusted, non-rate-limited sender");
  assert.ok(
    actionSection.includes('action === "TOGGLE_MUTE" && (!callId || activeCallState?.callId !== callId)'),
    "mute is scoped to the exact live call",
  );

  assert.ok(source.includes("ORB_CONTROL_MAX_PER_WINDOW"), "per-tab control rate limit exists");
  assert.ok(source.includes("orbControlRateLimited"), "per-tab control rate limit is enforced");
});

test("orb pill controls reject script-dispatched presses and accept requires the armed gesture", () => {
  const source = read("./orb-notifications.ts");
  assert.ok(source.includes("createAcceptGestureTracker"), "accept gesture tracking is wired");
  const acceptClick = source.slice(source.indexOf('acceptButton.addEventListener("click"'), source.indexOf('acceptButton.addEventListener("click"') + 700);
  assert.ok(acceptClick.includes("isGenuineEvent(event)"), "accept rejects untrusted events");
  assert.ok(acceptClick.includes("acceptGesture.isArmed"), "accept requires an armed genuine gesture");
  const declineClick = source.slice(source.indexOf('declineButton.addEventListener("click"'), source.indexOf('declineButton.addEventListener("click"') + 500);
  assert.ok(declineClick.includes("isGenuineEvent(event)"), "decline rejects untrusted events");
  const muteClick = source.slice(source.indexOf('muteButton.addEventListener("click"'), source.indexOf('muteButton.addEventListener("click"') + 400);
  assert.ok(muteClick.includes("isGenuineEvent(event)"), "mute rejects untrusted events");
});

test("production orb hosts carry no activity probes or stack geometry", () => {
  const content = read("./content.ts");
  const probe = content.slice(content.indexOf("function writeStackProbe"), content.indexOf("function writeStackProbe") + 400);
  assert.ok(probe.includes("IS_PRODUCTION"), "stack geometry probes are compiled out of production");
  const pillProbe = content.slice(content.indexOf("function updatePillProbe"), content.indexOf("function updatePillProbe") + 200);
  assert.ok(pillProbe.includes("IS_PRODUCTION"), "hover pill probes are compiled out of production");
  assert.ok(
    !/walletHost\.dataset\.(call|notify|stack|attention|blink|idle|opened)\b/.test(content),
    "the page-visible wallet host never carries activity state",
  );
  const notifications = read("./orb-notifications.ts");
  assert.ok(
    !/els\.host\.dataset\.(call|notify|stack|attention|blink)\b/.test(notifications),
    "the notification controller never writes activity state to the visible host",
  );
  assert.ok(
    !/portalHost\.dataset\.(call|active)\b/.test(notifications),
    "the portal host never carries call or active flags",
  );
});

test("the tamper watch is wired to both orb hosts and tears down on manipulation", () => {
  const content = read("./content.ts");
  assert.ok(content.includes("createOrbTamperWatch"), "tamper watch is imported");
  assert.ok(content.includes("tamperWatch.teardown()"), "manual teardown stops the watch");
  const watchBlock = content.slice(content.indexOf("createOrbTamperWatch({"), content.indexOf("createOrbTamperWatch({") + 900);
  assert.ok(watchBlock.includes("walletHost"), "the wallet orb is watched");
  assert.ok(watchBlock.includes("notifyHost"), "the notification portal is watched");
  assert.ok(watchBlock.includes("teardown()"), "manipulation tears the orb down");
});
