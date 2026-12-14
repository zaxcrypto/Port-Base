import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const src = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");
const aside = src("src/components/aside-quick-start.tsx");
const mobile = src("src/components/mobile-more-drawer.tsx");
const shortcuts = src("src/components/wallet-feature-shortcuts.tsx");
const promo = src("src/components/wallet-promo-banner.tsx");
const hook = src("src/lib/use-auth-gate.ts");
const useApi = src("src/lib/api/use-api.ts");

describe("useAuthGate - one guard for every quick-action entry point", () => {
  it("signed-in runs the action, signed-out redirects to sign-in with a return path", () => {
    expect(hook).toContain('if (signedIn) {');
    expect(hook).toContain("router.push(`/sign-in?next=");
    // The loading session never redirects either way - a wrong redirect is worse than a swallowed click.
    expect(hook).toContain('if (session.status === "loading") return;');
  });

  it("the return path carries the current path and query so the user lands back", () => {
    expect(hook).toContain("window.location.search");
    expect(hook).toContain("pathname + search");
  });
});

describe("desktop aside quick actions - signed-out clicks never open drawers", () => {
  it("action clicks are wrapped in the gate", () => {
    expect(aside).toContain("useAuthGate");
    const clickIdx = aside.indexOf("setActiveDrawer(key);");
    const gateIdx = aside.indexOf("gate(() => {");
    expect(gateIdx).toBeGreaterThanOrEqual(0);
    expect(gateIdx).toBeLessThan(clickIdx);
  });

  it("the edit-mode entry is gated too", () => {
    expect(aside).toContain("gate(() => {");
    expect(aside).toContain("setIsEditing(true);");
    const editIdx = aside.indexOf("setIsEditing(true);");
    const firstGate = aside.indexOf("gate(() => {");
    expect(firstGate).toBeLessThan(editIdx);
  });

  it("no mount-time wallet fetch at all - the address comes from the persisted snapshot", () => {
    // The grid used to fire GET /api/wallet on every mount just to key its saved order;
    // it now reads the persisted wallet snapshot, so there is no fetch to disable.
    expect(aside).not.toContain('useApi("/api/wallet"');
    expect(aside).toContain("getPersistedWalletSnapshot(");
  });
});

describe("mobile more drawer - same guard family", () => {
  it("action clicks are wrapped in the gate", () => {
    expect(mobile).toContain("useAuthGate");
    expect(mobile).toContain("gate(() => {");
  });

  it("no mount-time wallet fetch at all - the address comes from the persisted snapshot", () => {
    expect(mobile).not.toContain('useApi("/api/wallet"');
    expect(mobile).toContain("getPersistedWalletSnapshot(");
  });
});

describe("feature shortcuts and promo CTAs", () => {
  it("the CCTP bridge drawer open is gated", () => {
    expect(shortcuts).toContain("useAuthGate");
    expect(shortcuts).toContain("gate(() => setIsBridgeDrawerOpen(true))");
  });

  it("promo banner links redirect to sign-in when signed out instead of navigating", () => {
    expect(promo).toContain("useAuthGate");
    expect(promo).toContain("preventDefault");
    expect(promo).toContain("signedIn");
  });
});

describe("useApi enabled option - unauthenticated mounts never fire", () => {
  it("a disabled caller returns before any fetch or cache work", () => {
    expect(useApi).toContain("enabled?: boolean");
    expect(useApi).toContain("if (!enabled) return;");
    expect(useApi).toContain("timeoutMs, enabled, mode, modeIsolated, staleWhileRevalidate]");
  });

  it("default stays enabled so existing callers are unaffected", () => {
    expect(useApi).toContain("const enabled = options?.enabled ?? true;");
  });
});
