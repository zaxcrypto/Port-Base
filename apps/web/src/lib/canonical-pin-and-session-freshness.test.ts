import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

describe("canonical credential sheet geometry", () => {
  it("aligns MFA, PIN management, and send verification sheets to bottom-sliding geometry", () => {
    for (const path of [
      "src/components/mfa-step-up-modal.tsx",
      "src/app/(app)/settings/pin-management-sheet.tsx",
      "src/app/(app)/send/send-wizard.tsx",
    ]) {
      const source = read(path);
      expect(source, path).toContain("rounded-t-[28px]");
      expect(source, path).toContain('exit={{ y: "100%" }}');
      expect(source, path).toContain("transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}");
      if (path !== "src/app/(app)/send/send-wizard.tsx") expect(source, path).not.toContain("rounded-t-[36px]");
    }
    expect(read("src/components/mfa-step-up-modal.tsx")).toContain('<FazerMark3D className="w-7 shrink-0" />');
    expect(read("src/app/(app)/send/send-wizard.tsx")).toContain("lastVerifyIntent");
    expect(read("src/app/(app)/send/send-wizard.tsx")).toContain("const renderedVerifyIntent = activeVerifyIntent ?? lastVerifyIntent");
  });

  it("documents the permanent prohibition on centered credential modals", () => {
    const docs = read("../../docs/FAZER_DESIGN_SYSTEM.md");
    expect(docs).toContain("Permanent credential-sheet rule");
    expect(docs).toContain("must NEVER render as centered floating modals");
    expect(docs).toContain("bottom-anchored sliding sheets through `DrawerPortal`");
    expect(docs).toContain("must keep its final content mounted until the exit transition completes");
  });
});

describe("session freshness renewal", () => {
  it("renews updatedAt without overwriting createdAt on the current session row", () => {
    const session = read("src/lib/session.ts");
    expect(session).toContain("export async function refreshSessionFreshness");
    expect(session).toContain(".set({ updatedAt: now })");
    expect(session).not.toContain(".set({ createdAt: now, updatedAt: now })");
    expect(session).toContain(".where(eq(sessions.id, sessionId))");
    expect(session).toContain("export async function requireSessionAllowingSetup");
    expect(read("src/lib/auth.ts")).toContain("freshAge: 60 * 60 * 24");
  });

  it("renews freshness after every server-side credential verification", () => {
    const files = [
      "src/app/api/passkey/grant/route.ts",
      "src/app/api/pin/verify/route.ts",
      "src/app/api/auth/2fa/verify/pin/route.ts",
      "src/app/api/auth/2fa/verify/passkey/route.ts",
      "src/app/api/auth/2fa/verify/totp/route.ts",
      "src/app/api/auth/2fa/verify/password/route.ts",
      "src/app/api/auth/2fa/enroll/totp/verify/route.ts",
      "src/app/api/verify/intents/[intentId]/execute/route.ts",
    ];
    for (const file of files) {
      const source = read(file);
      expect(source, file).toContain("refreshSessionFreshness");
      expect(source, file).toContain("authSession.session.id");
    }
    expect(read("src/app/api/verify/intents/[intentId]/execute/route.ts")).toContain("refreshSessionFreshness(database, authSession.session.id).catch(() => {})");
  });

  it("grants passkey registration before 2FA enrollment adds a first passkey", () => {
    const wizard = read("src/features/profile/two-factor-wizard.tsx");
    expect(wizard).toContain("useApproval()");
    expect(wizard).toContain('approver.run({ type: "passkeys" }, grantPasskeyChange)');
    expect(wizard).toContain("<ApprovalPrompt approver={approver}");
    expect(wizard.indexOf("grantPasskeyChange")).toBeLessThan(wizard.indexOf("await addPasskey()"));
  });
});

describe("clean verification cancel flow", () => {
  it("separates verifying and cancelling state and never labels cancel as PIN verification", () => {
    const view = read("src/app/verify/[intentId]/verify-intent-view.tsx");
    expect(view).toContain("const [verifying, setVerifying] = useState(false)");
    expect(view).toContain("const [cancelling, setCancelling] = useState(false)");
    expect(view).toContain("cancelledRef.current = true");
    expect(view).toContain("setCancelling(true)");
    expect(view).toContain('busyLabel={verifying ? "Verifying PIN..." : null}');
    expect(view).toContain("disabled={verifying || cancelling || blockedByOcclusion}");
    expect(view).toContain("setVerifying(false);\n    setCancelling(true)");
    expect(view).toContain("disabled={cancelling} onClick={() => cancel()}");
    expect(view).toContain("if (cancelledRef.current) return;\n      if (res.ok && onResult");
    expect(view).toContain("if (!handedOff && !cancelledRef.current) setVerifying(false)");
    const cancel = view.slice(view.indexOf("const cancel = () =>"), view.indexOf('if (session.status === "loading"'));
    expect(cancel).not.toContain("if (verifying || cancelledRef.current) return");
    expect(cancel).not.toContain("setVerifying(true)");
    expect(cancel).not.toContain("setCancelled(true);\n    emitResult(payload(intentId, \"cancelled\"));\n  };\n\n  if (embedded");
  });

  it("aborts polling and fires cancellation in the background with keepalive", () => {
    const view = read("src/app/verify/[intentId]/verify-intent-view.tsx");
    expect(view).toContain("pollAbortRef = useRef<AbortController | null>(null)");
    expect(view).toContain("verificationAbortRef = useRef<AbortController | null>(null)");
    expect(view).toContain("signal: controller.signal");
    expect(view).toContain("pollAbortRef.current?.abort()");
    expect(view).toContain("verificationAbortRef.current?.abort()");
    expect(view).toContain("cancelPasskeyCeremony()");
    expect(view).toContain("keepalive: true");
    expect(view).toContain(".catch(() => {})");
    expect(view).toContain("if (embedded || onResult)");
  });

  it("ignores a passkey or execute response that lands after cancellation", () => {
    const view = read("src/app/verify/[intentId]/verify-intent-view.tsx");
    expect(view).toContain('if (cancelledRef.current) return;\n      await execute({ method: "passkey", assertion });');
    expect(view).toContain('if (cancelledRef.current) throw new PasskeyError("cancelled"');
    expect(view).toContain("} catch (err) {\n      if (cancelledRef.current) return;");
    expect(view).toContain("if (cancelledRef.current) return;\n      if (res.ok && onResult");
  });

  it("keeps the verification path free of programmatic external browser navigation", () => {
    for (const file of [
      "src/app/verify/[intentId]/verify-intent-view.tsx",
      "src/components/verify-payment-sheet.tsx",
      "src/components/approval-prompt.tsx",
      "src/components/floating-approval-sheet.tsx",
      "src/components/mfa-step-up-modal.tsx",
    ]) {
      const source = read(file);
      expect(source, file).not.toContain("window.open(");
      expect(source, file).not.toContain("location.assign");
      expect(source, file).not.toContain("location.href");
    }
    const view = read("src/app/verify/[intentId]/verify-intent-view.tsx");
    expect(view).toContain('target={onAnotherSite ? "_blank" : undefined}');
    expect(view).not.toContain('href="/settings#login-protection" target="_blank"');
    expect(view).toContain('if (!onResult && (surface === "telegram" || telegram?.WebApp?.close))');
  });

  it("keeps physical Escape cancellation live while PIN editing is disabled", () => {
    const pad = read("src/components/pin-pad.tsx");
    expect(pad).toContain("if (!keyboardActive) return;");
    expect(pad).not.toContain("if (!keyboardActive || disabled) return;");
    expect(pad).toContain('if (disabled) {\n        if (e.key === "Escape") onEscapeRef.current?.();');
  });

  it("keeps VerifyPaymentSheet cancellation out of the verifying state", () => {
    const sheet = read("src/components/verify-payment-sheet.tsx");
    const cancel = sheet.slice(sheet.indexOf("const handleCancel"), sheet.indexOf("const handlePasswordSubmit"));
    expect(cancel).toContain('setPin("")');
    expect(cancel).toContain('setPassword("")');
    expect(cancel).toContain("approver.cancel()");
    expect(cancel).not.toContain("if (checking) return");
    expect(cancel).not.toContain("verifying");
    expect(sheet).toContain("type=\"button\"\n        onClick={handleCancel}");
    expect(sheet).not.toContain("disabled={checking}\n        onClick={handleCancel}");
  });

  it("clears cancelled send verification without an error toast", () => {
    const wizard = read("src/app/(app)/send/send-wizard.tsx");
    const result = wizard.slice(wizard.indexOf("const handleVerifyResult"), wizard.indexOf("// Warm the guide image"));
    expect(result).toContain("setActiveVerifyIntent(null)");
    expect(result).toContain("setIsPreparingVerifyIntent(false)");
    const cancelled = result.slice(0, result.indexOf('if (result.status === "failed"'));
    expect(cancelled).not.toContain("toast.error");
  });
});
