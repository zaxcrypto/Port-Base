import { describe, expect, it } from "vitest";
import { shouldDismissModeOverlay } from "../lib/mode-overlay-rule";

const OPEN = 100_000;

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
