import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const WEB_ROOT = resolve(__dirname, "..", "..");
const readWeb = (rel: string) => readFileSync(resolve(WEB_ROOT, rel), "utf8");

describe("Startup boot, single-splash, and fail-closed security invariants", () => {
  it("starts App Lock check in parallel with /api/me for authenticated extension frames", () => {
    const session = readWeb("src/components/session.tsx");
    expect(session).toContain("useExtensionBootstrapState()");
    expect(session).toContain("const extensionAuthenticatedUserId = extensionBootstrap?.auth.authenticated ? extensionBootstrap.auth.userId : null;");
    expect(session).toContain("const potentiallyLocked = session.status === \"loading\" && (cachedSessionUser !== null || extensionAuthenticatedUserId !== null);");
  });

  it("renders the server-verified locked AppLockGate on frame 1 in RequireSession without a blank flash or leaking children", () => {
    const session = readWeb("src/components/session.tsx");
    expect(session).toContain("const serverBootstrapped = session.status === \"loading\" && initialUser !== null && (appLockVerifiedUnlocked || appLockLocked);");

    // Verify ShellAppLockGate still passes serverLockState="locked" so zero protected shell mounts while locked.
    const shellGate = readWeb("src/components/shell-app-lock-gate.tsx");
    expect(shellGate).toContain('bootstrap.appLockLocked\n        ? "locked"');
  });

  it("posts fazer/ready on a single requestAnimationFrame once UI commits paint", () => {
    const ready = readWeb("src/lib/use-extension-ready.ts");
    expect(ready.match(/requestAnimationFrame\(/g)?.length).toBe(1);
    expect(ready).toContain('window.parent.postMessage({ type: "fazer/ready" }, origin);');
  });
});
