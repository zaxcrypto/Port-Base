import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Step-up credentials use Fazer's canonical bottom-anchored sliding sheet. These source assertions
 * pin the portal geometry and exit-animation state retention so the PIN prompt cannot regress to a
 * centered desktop modal or snap closed before sliding down.
 */
const promptSrc = readFileSync(join(__dirname, "approval-prompt.tsx"), "utf8");
const hookSrc = readFileSync(join(__dirname, "..", "lib", "use-approval.ts"), "utf8");
const passkeySrc = readFileSync(join(__dirname, "..", "lib", "passkey.ts"), "utf8");
const floatingSrc = readFileSync(join(__dirname, "floating-approval-sheet.tsx"), "utf8");

describe("canonical step-up PIN sheet", () => {
  it("renders PIN asks through DrawerPortal, never inline or as a centered modal", () => {
    expect(promptSrc).toContain("DrawerPortal");
    expect(promptSrc).not.toContain("createPortal");
    expect(promptSrc).not.toContain("sm:items-center");
    expect(promptSrc).not.toContain("sm:rounded-[28px]");
    expect(promptSrc).not.toContain("items-center justify-center sm:");
    expect(promptSrc.indexOf("if (ask.isPin)")).toBeLessThan(promptSrc.indexOf('role="group"'));
    const inlinePart = promptSrc.slice(promptSrc.indexOf('role="group"'));
    expect(inlinePart).not.toContain("<PinPad");
  });

  it("uses the canonical bottom sheet geometry, logo, PIN pad, passkey switch, and cancel row", () => {
    expect(promptSrc).toContain('zIndex="z-[200]"');
    expect(promptSrc).toContain("rounded-t-[28px]");
    expect(promptSrc).toContain("w-full max-w-lg");
    expect(promptSrc).toContain("mx-auto mt-3 h-1.5 w-11 shrink-0 rounded-full bg-muted-foreground/25");
    expect(promptSrc).toContain('<FazerMark3D className="w-7" />');
    expect(promptSrc).toContain("Enter Your Fazer PIN");
    expect(promptSrc).toContain("<PinPad");
    expect(promptSrc).toContain("Use Passkey instead");
    expect(promptSrc).toContain("Cancel");
  });

  it("slides up and down with the canonical ease-out transition", () => {
    expect(promptSrc).toContain('initial={{ y: "100%" }}');
    expect(promptSrc).toContain("animate={{ y: 0 }}");
    expect(promptSrc).toContain('exit={{ y: "100%" }}');
    expect(promptSrc).toContain("transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}");
  });

  it("keeps the final PIN ask mounted while the exit animation runs", () => {
    expect(promptSrc).toContain("pinAskSnapshot");
    expect(promptSrc).toContain("setPinAskSnapshot(ask)");
    expect(promptSrc).toContain("const sheetAsk = pinAsk ?? pinAskSnapshot");
    expect(promptSrc).toContain("isOpen={Boolean(pinAsk)}");
  });

  it("keeps verification inside the sheet instead of flashing closed", () => {
    expect(promptSrc).toContain('busyLabel={verifying ? "Verifying PIN..." : null}');
    expect(hookSrc).toContain('"verifying"');
    expect(hookSrc).toContain('setPhase("verifying")');
    const submitBody = hookSrc.slice(hookSrc.indexOf("submit(password: string)"), hookSrc.indexOf("submit(password: string)") + 300);
    expect(submitBody).not.toContain("close()");
    expect(hookSrc).toContain("finally {");
  });

  it("cancelling resets the ask so the underlying form leaves its busy state", () => {
    expect(promptSrc).toContain("onClick={cancelAsk}");
    expect(promptSrc).toContain("approver.cancel()");
    expect(promptSrc).toContain("disabled={!pinAsk}");
    expect(promptSrc).not.toContain("if (checking) return;\n    setPasswordExpanded(false)");
  });

  it("races in-flight approval work against cancellation and ignores late passkey results", () => {
    expect(hookSrc).toContain("const generationRef = useRef(0)");
    expect(hookSrc).toContain("const cancelRunRef = useRef<(() => void) | null>(null)");
    expect(hookSrc).toContain("Promise.race([attempt(approval), cancellation])");
    expect(hookSrc).toContain("Promise.race([approve(action, error, generation), cancellation])");
    expect(hookSrc).toContain("cancelRunRef.current?.()");
    expect(hookSrc).toContain("cancelPasskeyCeremony()");
    expect(hookSrc).toContain("approveWithPasskey(action, () => isCurrent() && !passwordFallbackRef.current)");
    expect(hookSrc).toContain("if (generation !== generationRef.current) return;");
    expect(hookSrc).toContain("if (!isCurrent()) throw cancelledApproval();");
    expect(passkeySrc).toContain("WebAuthnAbortService.cancelCeremony()");
    expect(passkeySrc).toContain("if (!isActive()) throw new PasskeyError");
  });
});

describe("canonical floating approval sheet", () => {
  it("uses DrawerPortal as a bottom sheet for non-PIN approval prompts", () => {
    expect(floatingSrc).toContain("DrawerPortal");
    expect(floatingSrc).toContain('zIndex="z-[150]"');
    expect(floatingSrc).toContain("rounded-t-[28px]");
    expect(floatingSrc).toContain("mx-auto mt-3 h-1.5 w-11 shrink-0 rounded-full bg-muted-foreground/25");
    expect(floatingSrc).toContain('initial={{ y: "100%" }}');
    expect(floatingSrc).toContain('exit={{ y: "100%" }}');
    expect(floatingSrc).toContain("transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}");
    expect(floatingSrc).not.toContain("FloatingAsidePortal");
    expect(floatingSrc).not.toContain("bottom-5");
    expect(floatingSrc).toContain("onClose={approver.cancel}");
    expect(floatingSrc).toContain("<PasskeyApprovalSheet approver={approver} />");
    expect(floatingSrc).not.toContain("if (!checking) approver.cancel()");
  });

  it("never frames the PIN overlay inside the non-PIN approval sheet", () => {
    expect(floatingSrc).toContain("pinAsk");
    expect(floatingSrc).toContain("{pinAsk ? <ApprovalPrompt approver={approver} /> : null}");
  });
});
