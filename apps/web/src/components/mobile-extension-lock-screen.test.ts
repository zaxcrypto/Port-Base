import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isCompactLockSurfaceEnv, LOCK_MASCOT_CYCLE_MS, LOCK_MASCOT_THEMES, mascotSphereBackground, mascotThemeIndexForPalette, nextMascotThemeIndex } from "@/lib/lock-mascot-themes";

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

describe("mobile and extension full-screen lock", () => {
  it("defines the exact eight canonical mascot theme presets in order", () => {
    expect(LOCK_MASCOT_THEMES.map((theme) => theme.label)).toEqual([
      "Base Blue",
      "Arc Cyan",
      "Dark Purple",
      "Dark Blue",
      "Dark Red",
      "Dark Green",
      "Dark Brown",
      "Black & White",
    ]);
    expect(LOCK_MASCOT_THEMES.map((theme) => theme.id)).toEqual(["base-blue", "cyan", "purple", "blue", "red", "green", "brown", "mono"]);
    // Base Blue must exist: without it, a mainnet user on the default palette got theme[0] -
    // a cyan orb - while the drawer showed "Base Blue".
    expect(LOCK_MASCOT_THEMES[0]).toMatchObject({ hi: "#dbdbfe", mid: "#4d4dff", base: "#0000ff", deep: "#0000a8" });
    expect(LOCK_MASCOT_THEMES[1]).toMatchObject({ hi: "#e0f7fe", mid: "#67d0ee", base: "#33b7dd", deep: "#16708b" });
    expect(LOCK_MASCOT_THEMES[3]).toMatchObject({ accentLight: "#315cff", accentDark: "#8ea7ff" });
    expect(LOCK_MASCOT_THEMES[4]).toMatchObject({ hi: "#fca5a5", mid: "#f87171", base: "#e61937", deep: "#7d0d1e" });
    expect(LOCK_MASCOT_THEMES[5]).toMatchObject({ hi: "#a7f3d0", mid: "#34d399", base: "#10b981", deep: "#054023" });
    expect(LOCK_MASCOT_THEMES[6]).toMatchObject({ hi: "#fde68a", mid: "#f59e0b", base: "#c2672b", deep: "#3d1d0c" });
    expect(LOCK_MASCOT_THEMES[7]).toMatchObject({ accentLight: "#18181b", accentDark: "#f4f4f5" });
    const extensionBrand = read("../extension/src/brand.ts");
    for (const theme of LOCK_MASCOT_THEMES) {
      expect(extensionBrand).toContain(`hi: "${theme.hi}"`);
      expect(extensionBrand).toContain(`mid: "${theme.mid}"`);
      expect(extensionBrand).toContain(`base: "${theme.base}"`);
      expect(extensionBrand).toContain(`deep: "${theme.deep}"`);
    }
  });

  it("cycles every two seconds and wraps from the last theme to the first", () => {
    expect(LOCK_MASCOT_CYCLE_MS).toBe(2000);
    expect(nextMascotThemeIndex(0)).toBe(1);
    expect(nextMascotThemeIndex(7)).toBe(0);
    expect(mascotThemeIndexForPalette("base-blue")).toBe(0);
    expect(mascotThemeIndexForPalette("blue")).toBe(3);
    expect(mascotSphereBackground(LOCK_MASCOT_THEMES[3])).toBe(
      "radial-gradient(circle at 32% 28%, #a9baff 0%, #4f74ff 24%, #315cff 52%, #1d3bc4 100%)",
    );
  });

  it("scopes compact mode away from the desktop WebApp", () => {
    const base = { extensionSurface: null, isTma: false, isCapacitor: false, isMobileViewport: false };
    expect(isCompactLockSurfaceEnv(base)).toBe(false);
    expect(isCompactLockSurfaceEnv({ ...base, extensionSurface: "popup" })).toBe(true);
    expect(isCompactLockSurfaceEnv({ ...base, extensionSurface: "sidepanel" })).toBe(true);
    expect(isCompactLockSurfaceEnv({ ...base, extensionSurface: "float" })).toBe(true);
    expect(isCompactLockSurfaceEnv({ ...base, isMobileViewport: true })).toBe(true);
    expect(isCompactLockSurfaceEnv({ ...base, isTma: true })).toBe(true);
    expect(isCompactLockSurfaceEnv({ ...base, isCapacitor: true })).toBe(true);
  });

  it("keeps the desktop sheet path intact and delegates compact surfaces except inline Forgot PIN / passkey recovery", () => {
    const gate = read("src/components/app-lock-gate.tsx");
    expect(gate).toContain('if (isCompactLockSurface && effectiveView !== "forgot-pin" && effectiveView !== "passkey-recovery")');
    expect(gate).toContain("<MobileExtensionFullScreenLock");
    expect(gate.indexOf('if (isCompactLockSurface && effectiveView !== "forgot-pin" && effectiveView !== "passkey-recovery")')).toBeLessThan(
      gate.indexOf("Canonical FAZER_WIZARD bottom-connected slide-up sheet"),
    );
    expect(gate).toContain("rounded-t-[36px]");
    expect(gate).toContain("BlurredHomeSkeleton");
    expect(gate).toContain("(max-width: 767px)");
  });

  it("uses passkey-first collapsed controls and native keyboard code entry", () => {
    const screen = read("src/components/mobile-extension-lock-screen.tsx");
    expect(screen).not.toContain("PinPad");
    expect(screen).toContain("max-w-[224px]");
    expect(screen).toContain("bg-theme-btn");
    expect(screen).toContain("Verify with Passkey");
    expect(screen).toContain("Use another way");
    expect(screen).toContain("Use 6-Digit PIN");
    expect(screen).toContain('type={password ? "password" : "text"}');
    expect(screen).toContain('inputMode="numeric"');
    expect(screen).toContain('pattern="[0-9]*"');
    expect(screen).toContain("maxLength={6}");
    expect(screen).toContain('autoComplete="one-time-code"');
    expect(screen).toContain("if (next.length === 6) onComplete(next)");
    // Forgot PIN? is gated to the PIN view via optional onForgotPin (only wired when !methods.passkey).
    expect(screen).toContain('effectiveView === "pin" && onForgotPin');
  });

  it("renders compact inline Fazer brand, delicate PIN circles, micro handle above subtitle, and no top bar or mascot", () => {
    const screen = read("src/components/mobile-extension-lock-screen.tsx");
    expect(screen).toContain('text-[#315cff]');
    expect(screen).toContain('h-[22px]');
    expect(screen).toContain('text-[18px]');
    expect(screen).toContain('rounded-full');
    expect(screen).toContain('border-[#315cff] ring-2 ring-[#315cff]/25');
    expect(screen).not.toContain('<FazerLockMascot');
    expect(screen).toContain('<FazerLockOrb');
    expect(screen).not.toContain('var(--lock-accent-light)');
    expect(screen).not.toContain('var(--lock-accent-dark)');
    expect(screen).not.toContain("formattedHandle");
  });

  it("uses the crisp 3-zone layout with top-left brand, centered welcome block, and bottom footer", () => {
    const screen = read("src/components/mobile-extension-lock-screen.tsx");
    // Root: full-height flex column that scrolls gracefully on short viewports.
    expect(screen).toContain("fixed inset-0 z-[200] flex flex-col overflow-y-auto");
    // Zone 1: top-left inline brand with safe-area padding, no header links or close icon.
    expect(screen).toContain("shrink-0 px-5 pt-[max(1.5rem,env(safe-area-inset-top))]");
    // Zone 2: middle block centered in the remaining viewport.
    expect(screen).toContain("flex flex-1 flex-col items-center justify-center");
    // Zone 3: bottom-anchored footer with safe-area bottom clearance.
    expect(screen).toContain("pb-[max(1.5rem,env(safe-area-inset-bottom))]");
    // Welcome back heading in the center block - no name, handle, or avatar anywhere.
    expect(screen).toContain("Welcome back");
    expect(screen).not.toContain("rounded-full bg-muted px-2.5 py-1");
    expect(screen).not.toContain("avatarUrl");
    expect(screen).not.toContain("formattedHandle");
    // Crisp, clearly visible inactive circle borders on pure surface fill.
    expect(screen).toContain("border-muted-foreground/30 bg-card");
    expect(screen).not.toContain("border-border/60 bg-transparent");
    // Source order: brand header -> centered content -> bottom footer.
    const brandIdx = screen.indexOf("top-left inline brand");
    const centerIdx = screen.indexOf("Welcome back");
    const footerIdx = screen.indexOf("bottom-anchored footer");
    expect(brandIdx).toBeGreaterThan(-1);
    expect(brandIdx).toBeLessThan(centerIdx);
    expect(centerIdx).toBeLessThan(footerIdx);
    // Passkey trigger styling stays byte-identical (theme button preserved).
    expect(screen).toContain("bg-theme-btn");
    expect(screen).toContain("max-w-[224px]");
  });

  it("renders the orb above Welcome back with light gaze tracking, blinking, and no heavy shadows", () => {
    const screen = read("src/components/mobile-extension-lock-screen.tsx");
    const mascot = read("src/components/fazer-lock-mascot.tsx");
    // Orb sits directly above the heading in the centered block.
    expect(screen.indexOf("<FazerLockOrb")).toBeGreaterThan(-1);
    expect(screen.indexOf("<FazerLockOrb")).toBeLessThan(screen.indexOf("Welcome back"));
    // Typing reaction follows code entry; shake key wires the error reaction.
    expect(screen).toContain('reaction={effectiveView !== "passkey" && codeValue.length > 0 ? "typing" : "idle"}');
    expect(screen).toContain("shakeKey={shakeKey}");
    // Gaze tracking is rAF-throttled with a passive listener and tiny reach.
    expect(mascot).toContain("window.requestAnimationFrame");
    expect(mascot).toContain('window.addEventListener("pointermove", onMove, { passive: true })');
    expect(mascot).toContain("Math.min(3, dist / 60)");
    expect(mascot).toContain("window.cancelAnimationFrame");
    // Blinking cadence and reduced-motion pausing.
    expect(mascot).toContain("scaleY(0.1)");
    expect(mascot).toContain("prefers-reduced-motion");
    // Light elevation only: soft surface shadow, never a heavy black drop-shadow.
    expect(mascot).toContain("0 10px 24px rgba(15,23,42,0.10)");
    expect(mascot).not.toContain("rgba(0,0,0,0.5)");
    expect(mascot).not.toContain("rgba(0,0,0,0.4)");
    // Real brand assets: palette-matched sphere via the canonical helper.
    expect(mascot).toContain("mascotSphereBackground(theme)");
  });

  it("gates Forgot PIN to PIN-only recovery and routes extension sign-out to the web app account flow", () => {
    const screen = read("src/components/mobile-extension-lock-screen.tsx");
    expect(screen).toContain('effectiveView === "pin" && onForgotPin');
    expect(screen).not.toContain("settings#password");
    // Inside the extension, sign-out is a plain link opening fazer.pro settings in a real tab.
    expect(screen).toContain('href="/settings"');
    expect(screen).toContain('target="_blank"');
    expect(screen).toContain("desync extension and web session state");
    // Outside the extension the direct destructive sign-out stays exactly as before.
    expect(screen).toContain("onClick={onSignOut}");
    expect(screen).toContain("Signing out...");
    // Footer stays a single centered action.
    expect(screen).toContain("flex shrink-0 items-center justify-center px-6");
  });

  it("keeps rich exact mascot colors with subtle 3D shading and pauses motion safely", () => {
    const mascot = read("src/components/fazer-lock-mascot.tsx");
    expect(mascot).toContain('window.matchMedia("(prefers-reduced-motion: reduce)")');
    expect(mascot).toContain('document.addEventListener("visibilitychange", sync)');
    expect(mascot).toContain("document.hidden");
    expect(mascot).toContain("LOCK_MASCOT_CYCLE_MS");
    expect(mascot).toContain("3500");
    expect(mascot).toContain("scaleY(0.1)");
    expect(mascot).toContain("rgba(255,255,255,0.14)");
    expect(mascot).toContain("rgba(0,0,0,0.28)");
    expect(mascot).not.toContain("rgba(255,255,255,0.42)");
    expect(mascot).not.toContain("boxShadow: \"0");
    expect(read("src/app/globals.css")).toContain("@media (prefers-reduced-motion: no-preference)");
  });
});
