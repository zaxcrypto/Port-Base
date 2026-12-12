import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const sessionSrc = readFileSync(resolve(process.cwd(), "src/components/session.tsx"), "utf8");
const panelSignIn = readFileSync(resolve(process.cwd(), "src/app/panel/panel-sign-in.tsx"), "utf8");
const signInPage = readFileSync(resolve(process.cwd(), "src/app/sign-in/page.tsx"), "utf8");
const signInForm = readFileSync(resolve(process.cwd(), "src/app/sign-in/sign-in-form.tsx"), "utf8");

function signOutBody(): string {
  const start = sessionSrc.indexOf("const signOut = useCallback");
  const end = sessionSrc.indexOf("}, [router]);", start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return sessionSrc.slice(start, end);
}

describe("the sign-out transition", () => {
  it("flips the signing-out state synchronously, before any server round-trip", () => {
    const body = signOutBody();
    const flip = body.indexOf("setSigningOut(true)");
    const firstAwait = body.indexOf("await fetch(");
    expect(flip).toBeGreaterThan(-1);
    expect(firstAwait).toBeGreaterThan(-1);
    expect(flip, "the signing-out state must be set before the logout fetch is awaited").toBeLessThan(firstAwait);
  });

  it("reads signed-out and navigates synchronously, so no gate can re-engage mid-teardown", () => {
    const body = signOutBody();
    const firstAwait = body.indexOf("await fetch(");
    for (const marker of ['setSession({ status: "signed-out" })', 'router.replace("/sign-in")', "clearAllUserClientState()", "latest.current++"]) {
      const at = body.indexOf(marker);
      expect(at, `${marker} must run before the logout fetch is awaited`).toBeGreaterThan(-1);
      expect(at, `${marker} must run before the logout fetch is awaited`).toBeLessThan(firstAwait);
    }
  });

  it("never leaves the server teardown without a timeout", () => {
    const body = signOutBody();
    expect(body).toContain("AbortSignal.timeout(8_000)");
  });

  it("fans out to other tabs only after the server teardown, so they never revalidate a live cookie", () => {
    const body = signOutBody();
    const firstAwait = body.indexOf("await fetch(");
    const fanout = body.indexOf('postSessionSync({ type: "signed-out" })');
    expect(fanout).toBeGreaterThan(-1);
    expect(fanout, "the cross-tab fan-out must wait for the logout round-trip").toBeGreaterThan(firstAwait);
  });

  it("renders only the boot screen while signing out, ahead of every gate in the pipeline", () => {
    const branch = sessionSrc.indexOf('signingOut && pathname !== "/sign-in"');
    expect(branch).toBeGreaterThan(-1);
    const boot = sessionSrc.indexOf("<FazerBootScreen />", branch);
    expect(boot).toBeGreaterThan(branch);
    const mfaGate = sessionSrc.indexOf("<MfaLockGate");
    const appLockGate = sessionSrc.indexOf("<RouteAppLockGate");
    expect(branch, "the signing-out branch must precede the MFA gate").toBeLessThan(mfaGate);
    expect(branch, "the signing-out branch must precede the app lock gate").toBeLessThan(appLockGate);
  });

  it("never renders the PIN or passkey prompt from the signing-out branch", () => {
    const branchAt = sessionSrc.indexOf('signingOut && pathname !== "/sign-in"');
    const nextBranch = sessionSrc.indexOf("activeGate ===", branchAt);
    const slice = sessionSrc.slice(branchAt, nextBranch);
    expect(slice).not.toContain("PinPad");
    expect(slice).not.toContain("Passkey");
    expect(slice).not.toContain("RouteAppLockGate");
    expect(slice).not.toContain("children");
  });

  it("never lets a revalidation re-apply a session mid-transition", () => {
    expect(sessionSrc).toContain("if (request === latest.current && !signingOutRef.current)");
    // The retry backoff timer dies with the click, so no pending retry can fire behind the guard.
    const body = signOutBody();
    expect(body.indexOf("clearTimeout(retryTimer.current)")).toBeLessThan(body.indexOf("await fetch("));
  });

  it("releases the signing-out state when the navigation lands, with a failsafe", () => {
    expect(sessionSrc).toContain("if (signingOut) setSigningOut(false);");
    expect(sessionSrc).toContain("if (!signingOut) signingOutRef.current = false;");
    expect(sessionSrc).toContain("signingOutRef.current = true;");
    expect(sessionSrc).toContain("setTimeout(() => setSigningOut(false), 8000)");
  });
});

describe("unauthenticated entry points", () => {
  it("the sign-in page renders the violet split-screen with the brand panel and the form", () => {
    expect(signInPage).toContain("<BrandPanel />");
    expect(signInPage).toContain("<SignInForm />");
    expect(signInPage).toContain("Sign in to Fazer");
    expect(signInPage).toContain('data-palette="purple"');
  });

  it("the sign-in form offers both Google and the email code flow", () => {
    expect(signInForm).toContain("Continue with Google");
    expect(signInForm).toContain("/api/auth/email-otp/send-verification-otp");
    expect(signInForm).toContain("/api/auth/sign-in/email-otp");
  });

  it("the panel sign-in matches the new experience and never the legacy wallet screen", () => {
    expect(panelSignIn).not.toContain("Create your Fazer wallet");
    expect(panelSignIn).toContain("Sign in to Fazer");
    expect(panelSignIn).toContain("Continue with Google");
  });

  it("the panel sign-in carries the email code flow in-frame", () => {
    expect(panelSignIn).toContain("/api/auth/email-otp/send-verification-otp");
    expect(panelSignIn).toContain("/api/auth/sign-in/email-otp");
    expect(panelSignIn).toContain("you@example.com");
  });

  it("no surface anywhere in the app still renders the legacy wallet headline", () => {
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((entry) => {
        const full = resolve(dir, entry);
        if (statSync(full).isDirectory()) return entry === "node_modules" ? [] : walk(full);
        return full.endsWith(".tsx") ? [full] : [];
      });
    const offenders = walk(resolve(process.cwd(), "src")).filter((file) => {
      if (file.endsWith(".test.tsx")) return false;
      return readFileSync(file, "utf8").includes("Create your Fazer wallet");
    });
    expect(offenders).toEqual([]);
  });
});
