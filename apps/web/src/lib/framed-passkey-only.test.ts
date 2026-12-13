import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Batch 2B: inside another site's frame, direct sends (crypto and fazer-user) confirm with a
 * passkey or not at all. A PIN or password typed into the frame can be overlayed or keylogged
 * by the outer page; the passkey ceremony is browser chrome it cannot touch. The intent-bound
 * PIN fallback of /verify/[intentId] is a separate, deliberately exempt flow.
 */
function read(path: string): string {
  return readFileSync(resolve(process.cwd(), path), "utf8");
}

describe("framed direct sends are passkey-only", () => {
  it("threads the passkeyOnly constraint through the step-up bus", () => {
    const bus = read("src/lib/mfa-step-up-bus.ts");
    expect(bus).toContain("passkeyOnly?: boolean");
    expect(bus).toContain('export function requestMfaStepUp(\n  actionScope: MfaActionScope,\n  title?: string,\n  opts?: { passkeyOnly?: boolean },');
    expect(bus).toContain("opts?.passkeyOnly ? { passkeyOnly: true } : {}");
    // The 403-fallback retry path carries the same constraint, not a fresh unconstrained sheet.
    expect(bus).toContain("await requestMfaStepUp(actionScope, title, opts)");
  });

  it("the send wizard constrains every send-scope step-up inside another site's frame", () => {
    const wizard = read("src/app/(app)/send/send-wizard.tsx");
    expect(wizard).toContain("const stepUpOpts = onAnotherSite ? { passkeyOnly: true as const } : undefined;");
    // Both the pre-click request and each retry round carry the constraint.
    const requests = wizard.match(/requestMfaStepUp\("send", "Confirm Transfer", stepUpOpts\)/g) ?? [];
    expect(requests.length).toBeGreaterThanOrEqual(2);
    // All three execute paths (/api/send, /api/send/fazer, /api/send/crypto) pass it to the fallback too.
    const fallbacks = wizard.match(/"Confirm Transfer",\n\s+stepUpOpts,/g) ?? [];
    expect(fallbacks.length).toBe(3);
  });

  it("the modal hard-blocks non-passkey users instead of offering a weaker factor", () => {
    const modal = read("src/components/mfa-step-up-modal.tsx");
    expect(modal).toContain('"passkey-required"');
    expect(modal).toContain('passkeyOnly = false');
    // The constraint filters methods before any view logic runs: passkey or nothing.
    const filters = modal.match(/\.filter\(\(method\) => method === "passkey"\)/g) ?? [];
    expect(filters.length).toBeGreaterThanOrEqual(2);
    expect(modal).toContain('setView("passkey-required")');
    // The hard block escape is a top-level opening of the same page on Fazer.
    expect(modal).toContain("Continue on Fazer");
    expect(modal).toContain('target="_blank"');
    expect(modal).toContain("A passkey is required to send inside another site.");
    // The host threads the request's constraint into the modal.
    expect(modal).toContain("passkeyOnly={pending?.passkeyOnly === true}");
  });

  it("the intent-bound /verify fallback is unaffected: it never constrains methods", () => {
    const verify = read("src/app/verify/[intentId]/verify-intent-view.tsx");
    expect(verify).not.toContain("passkeyOnly");
    // The unified-verification PIN execution path remains exactly as the design intends it.
    const execute = read("src/app/api/verify/intents/[intentId]/execute/route.ts");
    expect(execute).toContain("verifyCurrentPin");
  });

  it("the passkey-required view never falls back to PIN mid-ceremony inside the frame", () => {
    const modal = read("src/components/mfa-step-up-modal.tsx");
    // The mid-ceremony PIN fallback is gated on `pin` being in the enrolled list - which the
    // passkeyOnly filter removes entirely, so the fallback can never appear in a framed send.
    const ceremony = modal.slice(modal.indexOf("const verifyPasskey"), modal.indexOf("const verifyPasskey") + 3000);
    expect(ceremony).toContain('enrolled?.includes("pin")');
  });
});
