import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Step-up feedback is the passkey sheet now, not a toast: the approval hook drives a
 * "preparing" -> "passkey" -> "verifying" -> "idle" lifecycle that PasskeyApprovalSheet
 * renders. These patterns pin that lifecycle in use-approval, where every verified
 * action flows through.
 */
const hookSrc = readFileSync(join(__dirname, "use-approval.ts"), "utf8");
const promptSrc = readFileSync(join(__dirname, "..", "components", "approval-prompt.tsx"), "utf8");
const floatingSrc = readFileSync(join(__dirname, "..", "components", "floating-approval-sheet.tsx"), "utf8");

describe("step-up preparing feedback", () => {
  it("the hook exposes a preparing phase instead of preparing toasts", () => {
    expect(hookSrc).toContain('"idle" | "preparing" | "passkey" | "password" | "verifying"');
    expect(hookSrc).toContain('setPhase("preparing")');
    expect(hookSrc).not.toContain("toast.loading");
    expect(hookSrc).not.toContain("step-up-preparing");
    expect(hookSrc).not.toContain("Preparing Passkey verification...");
  });

  it("the passkey assertion flips the phase to verifying right after it lands", () => {
    const passkeyAt = hookSrc.indexOf("await approveWithPasskey(action");
    const verifyingAt = hookSrc.indexOf('setPhase("verifying")');
    expect(passkeyAt).toBeGreaterThan(-1);
    expect(verifyingAt).toBeGreaterThan(passkeyAt);
  });

  it("verifying auto-dismisses after a beat only while the run stays in flight", () => {
    expect(hookSrc).toContain('"passkeyAssertion" in approval');
    expect(hookSrc).toContain("1200");
    const timer = hookSrc.slice(hookSrc.indexOf("setTimeout"), hookSrc.indexOf("setTimeout") + 300);
    expect(timer).toContain("generationRef.current === generation");
    expect(timer).toContain("!pending.current");
    expect(timer).toContain('setPhase("idle")');
  });

  it("the passkey sheet shows each phase's one-line status, centered", () => {
    expect(promptSrc).toContain("PasskeyApprovalSheet");
    expect(promptSrc).toContain("Getting things ready...");
    expect(promptSrc).toContain("Waiting for your passkey...");
    expect(promptSrc).toContain("Verifying passkey...");
    expect(promptSrc).toContain('aria-live="polite"');
    expect(promptSrc).toContain("Confirm with Passkey");
    expect(promptSrc).toContain("motion-reduce:animate-none");
  });

  it("the passkey sheet offers the PIN/password fallback only when the hook allows it", () => {
    expect(promptSrc).toContain("approver.canUsePassword");
    expect(promptSrc).toContain("approver.usePasswordInstead");
    expect(promptSrc).toContain('approver.isPin ? "Use PIN instead" : "Use password instead"');
    expect(hookSrc).toContain("usePasswordInstead()");
    expect(hookSrc).toContain('phase !== "passkey" || !canUsePassword');
    expect(hookSrc).toContain("passwordFallbackRef.current = true");
    // The fallback aborts the WebAuthn ceremony; passkey-only flows never offer it.
    expect(hookSrc).toContain("!passkeyOnly && status.password.set && !status.password.lockedUntil");
  });

  it("the passkey sheet renders exactly once per approval surface", () => {
    // ApprovalPrompt owns it; FloatingApprovalSheet mounts it once for the legacy ask sheet.
    expect(promptSrc.split("<PasskeyApprovalSheet").length - 1).toBe(1);
    expect(floatingSrc.split("<PasskeyApprovalSheet").length - 1).toBe(1);
    expect(floatingSrc).not.toContain("Waiting for your passkey");
  });

  it("the swap view mounts the approval sheet outside the review-only branch", () => {
    const swapSrc = readFileSync(join(__dirname, "..", "components", "swap-view.tsx"), "utf8");
    expect(swapSrc).toContain("const approvalUi = <FloatingApprovalSheet approver={swapApprover} />;");
    // The element is defined once, before the step branches, and rendered in each.
    expect(swapSrc.indexOf("const approvalUi")).toBeLessThan(swapSrc.indexOf('if (step === "swapping")'));
    expect(swapSrc.split("{approvalUi}").length - 1).toBeGreaterThanOrEqual(4);
    expect(swapSrc.split("<FloatingApprovalSheet").length - 1).toBe(1);
  });
});
