import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(__dirname, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

describe("strict onboarding gate", () => {
  it("every protected app layout redirects server-side before rendering", () => {
    // Shell routes share the persistent (app) group layout, which runs the server
    // guard once per cold entry; per-route guard re-checks on every navigation were a
    // waterfall with no added protection (setup completion is monotonic). Refunds
    // keeps its own surface-aware layout with the guard.
    const groupLayout = read(join("app", "(app)", "layout.tsx"));
    expect(groupLayout, "group layout must call the server guard").toContain("redirectIfSetupIncomplete");
    expect(groupLayout, "group layout must block on the request").toContain("instant = false");
    const refundsLayout = read(join("app", "refunds", "layout.tsx"));
    expect(refundsLayout, "refunds layout must call the server guard").toContain("redirectIfSetupIncomplete");
    expect(refundsLayout, "refunds layout must block on the request").toContain("instant = false");
  });

  it("the server guard treats wallet-without-PIN as incomplete and redirects to /setup", () => {
    const guard = read("lib/setup-guard.ts");
    expect(guard).toContain('redirect(`/setup?next=');
    // Both halves of the completion rule: payment password AND claimed Fazer ID profile.
    expect(guard).toContain("!approvals.password || profile === null");
    // MFA/2SV-pending sessions are left to their own gates, never redirected (no loops).
    expect(guard).toContain("mfaVerified");
    expect(guard).toContain("isTwoStepLocked");
  });

  it("requireUser refuses unfinished onboarding with 403 ONBOARDING_REQUIRED", () => {
    const session = read("lib/session.ts");
    expect(session).toContain("ONBOARDING_REQUIRED");
    expect(session).toContain("onboardingIncomplete");
    // Completion rule: PIN/password hash present AND profile row present.
    expect(session).toContain("!pinRow?.hash || !profileRow");
  });

  it("caches only a completed onboarding for a few minutes; an incomplete user is re-queried every call", () => {
    // Source-guard test: the cache is a module-level Map behind React cache(), so requireUser
    // cannot be exercised in-process. The shape asserted below is what makes it safe:
    const session = read("lib/session.ts");
    // Positive completion is memoized per user behind a TTL.
    expect(session).toContain("onboardingCompleteUntil");
    expect(session).toContain("ONBOARDING_COMPLETE_TTL_MS");
    expect(session).toContain("knownUntil && knownUntil > Date.now()");
    // The cache is written only when the checks actually passed (pinRow && profileRow) -
    // an incomplete result is never latched, so an unfinished user is re-queried on every
    // request and cannot slip through after being checked once.
    expect(session).toContain("if (!incomplete) {");
    // The set call exists exactly once and sits inside the !incomplete branch.
    expect(session.indexOf("onboardingCompleteUntil.set")).toBeGreaterThan(session.indexOf("if (!incomplete) {"));
    expect(session.indexOf("onboardingCompleteUntil.set")).toBe(session.lastIndexOf("onboardingCompleteUntil.set"));
  });

  it("setup-completion endpoints stay reachable during onboarding", () => {
    for (const route of ["wallet/route.ts", "wallet/provision/route.ts", "pin/route.ts", "profile/route.ts", "passkey/grant/route.ts"]) {
      const source = read(join("app", "api", ...route.split("/")));
      expect(
        source.includes("requireUserAllowingSetup") || source.includes("requireSessionAllowingSetup"),
        `${route} must use the setup-allowing variant`,
      ).toBe(true);
    }
    const session = read("lib/session.ts");
    expect(session).toContain("allowIncompleteSetup");
  });

  it("claim endpoints stay reachable for recipients who have not finished setup", () => {
    for (const route of ["claim/route.ts", "claim/linked/route.ts", "claim/verify-password/route.ts"]) {
      const source = read(join("app", "api", ...route.split("/")));
      expect(source, `${route} must use the setup-allowing variant`).toContain("requireUserAllowingSetup");
    }
  });

  it("the setup wizard auto-advances a resumed session straight to the PIN step", () => {
    const flow = read("app/setup/setup-flow.tsx");
    expect(flow).toContain("autoAdvancedToPin");
    expect(flow).toContain('setStep("pin-new")');
    // The latch fires only when no payment password exists yet.
    expect(flow).toContain("session.security.password");
  });


});

describe("email otp verify transition", () => {
  const form = read("app/sign-in/sign-in-form.tsx");

  it("success locks the button instead of flipping back to Verify", () => {
    expect(form).toContain("setVerified(true)");
    // No busy reset on the success path: the button stays disabled until the route unmounts.
    const successPath = form.slice(form.indexOf("setVerified(true)"), form.indexOf("setVerified(true)") + 400);
    expect(successPath).not.toContain("setEmailBusy(false)");
    expect(form).toContain('"Signing in…"');
  });

  it("failure still resets the button so the user can retry", () => {
    expect(form).toContain("That code didn't work");
    expect(form.match(/setEmailBusy\(false\)/g)?.length ?? 0).toBeGreaterThan(0);
  });

  it("post-auth routes are prefetched while the user types their code", () => {
    expect(form).toContain("router.prefetch");
  });
});
