import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isOnAnotherSite } from "./on-another-site";

// The extension-frame cases below exercise the pinned-extension exemption, so pin the test ID.
process.env.FAZER_EXTENSION_IDS = "abcdefghijklmnopabcdefghijklmnop";

const DOTS = "https://dots.example";
const EXTENSION = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";

describe("isOnAnotherSite", () => {
  it("is false for the site itself, and for the extension's popup and side panel", () => {
    expect(isOnAnotherSite(false, [], DOTS)).toBe(false);
    expect(isOnAnotherSite(true, [EXTENSION], DOTS)).toBe(false);
    expect(isOnAnotherSite(true, [DOTS], DOTS)).toBe(false);
  });

  it("is true for the wallet the extension draws on X, and for X framing the site itself", () => {
    expect(isOnAnotherSite(true, [EXTENSION, "https://x.com"], DOTS)).toBe(true);
    expect(isOnAnotherSite(true, ["https://x.com"], DOTS)).toBe(true);
  });

  it("allows intent-bound PIN fallback only with in-frame plain-view protection", () => {
    const view = readFileSync(new URL("../app/verify/[intentId]/verify-intent-view.tsx", import.meta.url), "utf8");
    expect(view).toContain("useInPlainView(controlsEl, onAnotherSite)");
    expect(view).toContain("if (verifying || cancelledRef.current || occluded.current) return");
    expect(view).toContain('execute({ method: "pin", pin: enteredPin })');
    expect(view).toContain('setManualMode("pin")');
    const execute = readFileSync(new URL("../app/api/verify/intents/[intentId]/execute/route.ts", import.meta.url), "utf8");
    expect(execute).toContain("verifyCurrentPin");
    expect(execute).toContain("verificationIntentActionScope(existing.intent)");
    expect(execute).toContain("claimPendingIntentAtomically");
  });

  it("assumes another site when a framed page can't see who frames it", () => {
    expect(isOnAnotherSite(true, undefined, DOTS)).toBe(true);
  });
});
