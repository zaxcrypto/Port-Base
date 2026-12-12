import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { getMfaStepUpView, notifyMfaStepUpView, subscribeMfaStepUpView } from "./mfa-step-up-bus";

describe("mfa step-up view broadcast", () => {
  it("delivers live view updates to subscribers and tracks the current view", () => {
    const seen: (string | null)[] = [];
    const unsubscribe = subscribeMfaStepUpView((view) => seen.push(view));
    notifyMfaStepUpView("passkey");
    notifyMfaStepUpView("pin");
    notifyMfaStepUpView(null);
    unsubscribe();
    notifyMfaStepUpView("passkey");
    expect(seen).toEqual(["passkey", "pin", null]);
    expect(getMfaStepUpView()).toBe("passkey");
    notifyMfaStepUpView(null);
  });

  it("the modal publishes its live view while open and null when closed", () => {
    const modalSrc = readFileSync(resolve(process.cwd(), "src/components/mfa-step-up-modal.tsx"), "utf8");
    expect(modalSrc).toContain("notifyMfaStepUpView(isOpen ? view : null)");
  });

  it("cancel stays enabled and immediately resets PIN, TOTP, password, and passkey verification state", () => {
    const modalSrc = readFileSync(resolve(process.cwd(), "src/components/mfa-step-up-modal.tsx"), "utf8");
    const cancel = modalSrc.slice(modalSrc.indexOf("const cancelVerification"), modalSrc.indexOf("const verifyPasskey"));
    expect(cancel).toContain("verificationGeneration.current += 1");
    expect(cancel).toContain("cancelPasskeyCeremony()");
    expect(cancel).toContain("verificationAbortRef.current?.abort()");
    expect(cancel).toContain("setBusy(false)");
    expect(cancel).toContain("setError(null)");
    expect(cancel).toContain('setPin("")');
    expect(cancel).toContain('setCode("")');
    expect(cancel).toContain('setPassword("")');
    expect(cancel).toContain("onCancel()");
    expect(cancel).not.toContain("toast.error");
    expect(modalSrc).toContain("onClose={cancelVerification}");
    expect(modalSrc).not.toContain("onClose={() => !busy && onCancel()}");
    expect(modalSrc).not.toContain("disabled={busy}\n            onClick={cancelVerification}");
  });

  it("uses a generation plus abort controller so late PIN, TOTP, and passkey responses are ignored", () => {
    const modalSrc = readFileSync(resolve(process.cwd(), "src/components/mfa-step-up-modal.tsx"), "utf8");
    expect(modalSrc).toContain("const verificationGeneration = useRef(0)");
    expect(modalSrc).toContain("const verificationAbortRef = useRef<AbortController | null>(null)");
    expect(modalSrc).toContain("const { generation, controller } = beginVerification()");
    expect(modalSrc).toContain("generation === verificationGeneration.current");
    expect(modalSrc.match(/signal: controller\.signal/g)).toHaveLength(4);
    expect(modalSrc).toContain('if (!isCurrent()) throw new PasskeyError("cancelled"');
    expect(modalSrc).toContain("if (!isCurrent()) return;");
    expect(modalSrc).toContain("finishVerification(controller)");
    expect(modalSrc).toContain("if (isCurrent()) setBusy(false)");
  });

  it("remounts a replaced step-up request and invalidates the old sheet on unmount", () => {
    const modalSrc = readFileSync(resolve(process.cwd(), "src/components/mfa-step-up-modal.tsx"), "utf8");
    expect(modalSrc).toContain("setRequestSerial((serial) => serial + 1)");
    expect(modalSrc).toContain("key={requestSerial}");
    expect(modalSrc).toContain("A replaced or unmounted sheet is a cancellation too");
  });
});
