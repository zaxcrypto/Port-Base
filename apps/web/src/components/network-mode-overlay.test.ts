import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { overlayAllowsPointerEvents, shouldDismissModeOverlay } from "../lib/mode-overlay-rule";

const OPEN = 100_000;
const SRC = join(__dirname, "..");
const read = (path: string) => readFileSync(join(SRC, path), "utf8");

function resolution(mode: string, at: number) {
  return { mode, at };
}

describe("shouldDismissModeOverlay (branded mode-switch splash)", () => {
  it("never dismisses inside the minimum frame, even when data resolves instantly", () => {
    // A cached flip-back must not strobe the brand: resolution one millisecond after opening
    // still waits out the minimum frame.
    expect(
      shouldDismissModeOverlay({
        openAt: OPEN,
        now: OPEN + 300,
        targetMode: "testnet",
        resolution: resolution("testnet", OPEN + 1),
      }),
    ).toBe(false);
  });

  it("dismisses the instant the target mode's wallet read settles after the minimum frame", () => {
    expect(
      shouldDismissModeOverlay({
        openAt: OPEN,
        now: OPEN + 1_200,
        targetMode: "testnet",
        resolution: resolution("testnet", OPEN + 900),
      }),
    ).toBe(true);
  });

  it("stays up while the target mode has not resolved yet", () => {
    expect(
      shouldDismissModeOverlay({
        openAt: OPEN,
        now: OPEN + 2_000,
        targetMode: "testnet",
        resolution: null,
      }),
    ).toBe(false);
  });

  it("ignores resolutions stamped for the other mode or before the flip", () => {
    // Mainnet settling proves nothing about the testnet the user just switched into.
    expect(
      shouldDismissModeOverlay({
        openAt: OPEN,
        now: OPEN + 2_000,
        targetMode: "testnet",
        resolution: resolution("mainnet", OPEN + 1_500),
      }),
    ).toBe(false);
    // A resolution that pre-dates the flip belongs to the pre-switch display, not this one.
    expect(
      shouldDismissModeOverlay({
        openAt: OPEN,
        now: OPEN + 2_000,
        targetMode: "testnet",
        resolution: resolution("testnet", OPEN - 500),
      }),
    ).toBe(false);
  });

  it("hard-caps the splash so a dead read never holds it hostage", () => {
    expect(
      shouldDismissModeOverlay({
        openAt: OPEN,
        now: OPEN + 8_000,
        targetMode: "testnet",
        resolution: null,
      }),
    ).toBe(true);
  });

  it("does not depend on navigation state, so tab and in-app view switches can never trigger it", () => {
    // Structural pin: the dismissal inputs are the open timestamp, the target mode and the
    // wallet resolution only. Visibility and route changes never enter the rule, and the open
    // trigger is a mode VALUE flip - which navigation never performs.
    expect(
      shouldDismissModeOverlay({
        openAt: OPEN,
        now: OPEN + 700,
        targetMode: "testnet",
        resolution: resolution("testnet", OPEN + 650),
      }),
    ).toBe(true);
  });
});

describe("overlay click-freeze regression (post-dismissal interactivity)", () => {
  it("only the fully open splash may intercept pointer events", () => {
    // The freeze regression: an invisible-but-mounted overlay at z-220 blocked every click in
    // the panel after the splash finished. Closed renders nothing, closing is already inert.
    expect(overlayAllowsPointerEvents("open")).toBe(true);
    expect(overlayAllowsPointerEvents("closing")).toBe(false);
    expect(overlayAllowsPointerEvents("closed")).toBe(false);
  });

  it("arms the unmount timer in its own closing-phase effect so dismissal cleanup cannot cancel it", () => {
    // The original bug: the close timer was created inside the dismissal effect whose cleanup
    // ran the moment "closing" was entered - cancelling the very unmount it was meant to perform
    // and leaving the invisible overlay mounted forever.
    const src = read("components/network-mode-overlay.tsx");
    const closingEffect = src.slice(src.indexOf('if (phase !== "closing") return;'));
    expect(closingEffect.slice(0, 400)).toContain('setTimeout(() => setPhase("closed"), FADE_OUT_MS)');
    expect(src).not.toContain("closeTimer");
  });

  it("unmounts entirely once closed so no viewport-covering element survives", () => {
    const src = read("components/network-mode-overlay.tsx");
    expect(src).toContain('if (phase === "closed") return null;');
  });

  it("applies pointer-events-none through the shared rule while fading", () => {
    const src = read("components/network-mode-overlay.tsx");
    expect(src).toContain("overlayAllowsPointerEvents(phase)");
    expect(src).toContain("pointer-events-none opacity-0");
  });
});

describe("cold-boot convergence suppression (setup splash regression)", () => {
  it("never opens the splash before any wallet read has settled this page load", () => {
    // The setup-splash regression: server-preference hydration flipping the mode seconds after
    // mount opened the branded splash on /setup, where no live wallet reader exists - so no
    // resolution signal ever arrived and the splash held for the full 8s cap over a wizard that
    // was never in the old mode, then vanished to reveal finished provisioning. Boot-time
    // convergence has no settled wallet on screen to cover, so it must not splash at all.
    const src = read("components/network-mode-overlay.tsx");
    const openLogic = src.slice(src.indexOf("if (mode !== observed.mode)"));
    expect(openLogic.slice(0, 1100)).toContain('if (resolution !== null) setPhase("open");');
  });
});
