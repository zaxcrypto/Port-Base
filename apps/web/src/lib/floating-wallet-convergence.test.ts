import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveMirrorPaletteAdoption } from "./personalization";

/**
 * Regression pins for the floating wallet frame: mild translucent-white action buttons and
 * server-authoritative network-mode convergence without polling, plus the mount-time palette
 * mirror adoption rules.
 */

describe("resolveMirrorPaletteAdoption", () => {
  it("adopts a valid mirror palette that differs from the current resolution", () => {
    expect(resolveMirrorPaletteAdoption("purple", "mainnet", "base-blue")).toBe("purple");
  });

  it("returns null when the mirror already matches the current resolution", () => {
    expect(resolveMirrorPaletteAdoption("purple", "mainnet", "purple")).toBeNull();
  });

  it("adopts base-blue on testnet too, since every palette is valid in both modes", () => {
    // Cross-mode leftovers are filtered by the mode-agreement check upstream, not by palette
    // validity: when the worker and frame agree on the mode, the mirror is a genuine pick.
    expect(resolveMirrorPaletteAdoption("base-blue", "testnet", "cyan")).toBe("base-blue");
  });

  it("accepts any valid palette on testnet", () => {
    expect(resolveMirrorPaletteAdoption("purple", "testnet", "cyan")).toBe("purple");
  });

  it("rejects non-string garbage", () => {
    expect(resolveMirrorPaletteAdoption(undefined, "mainnet", "base-blue")).toBeNull();
    expect(resolveMirrorPaletteAdoption(42, "mainnet", "base-blue")).toBeNull();
    expect(resolveMirrorPaletteAdoption("chartreuse", "mainnet", "base-blue")).toBeNull();
  });
});

describe("floating wallet button styling pins", () => {
  const globals = readFileSync(join(__dirname, "..", "app", "globals.css"), "utf-8");
  const panelCompact = readFileSync(join(__dirname, "..", "app", "panel", "panel-compact.tsx"), "utf-8");

  it("the compact hero utility is one flat mild translucent white fill", () => {
    const start = globals.indexOf("@utility hero-liquid-glass-compact");
    const end = globals.indexOf(String.fromCharCode(10) + "}", start);
    const body = globals.slice(start, end === -1 ? start + 1500 : end);
    expect(body).toContain("background: rgba(255, 255, 255, 0.13);");
    expect(body).toContain("border: 1px solid rgba(255, 255, 255, 0.24);");
    // No dark tint, no saturated bleed, no heavy shadows, no specular gradient.
    expect(body).not.toContain("linear-gradient");
    expect(body).not.toContain("saturate(");
    expect(body).not.toContain("box-shadow");
    expect(body).not.toMatch(/rgba\(0,\s*0,/);
  });

  it("the compact hero utility hover brightens to the unified spec", () => {
    expect(globals).toMatch(/hero-liquid-glass-compact[\s\S]*?&:hover\s*{\s*background: rgba\(255, 255, 255, 0\.22\);/);
  });

  it("the compact panel top-right buttons carry hairline borders without any double ring", () => {
    expect(panelCompact).not.toContain("ring-1 ring-white");
    expect(panelCompact).toContain("border-white/[0.24]");
    expect(panelCompact).toContain("bg-white/[0.13]");
    expect(panelCompact).toContain("hover:bg-white/[0.22]");
  });

  it("the compact hero icons render crisp white with no dark drop shadow", () => {
    expect(panelCompact).not.toContain("drop-shadow-");
  });
});

describe("mode convergence stays event-driven", () => {
  it("no polling loops exist in the hydration and bridge modules", () => {
    for (const file of ["network-mode-client.ts", "extension-bridge.ts", "personalization.tsx"]) {
      const source = readFileSync(join(__dirname, file), "utf-8");
      expect(source, `${file} must not poll`).not.toContain("setInterval");
    }
  });

  it("server hydration fires no extra request machinery of its own", () => {
    // The convergence rides on the /api/me session resolution already in flight on mount: the
    // hydration entrypoint must stay a pure local arbitration over the already-fetched value.
    const source = readFileSync(join(__dirname, "network-mode-client.ts"), "utf-8");
    const hydration = source.slice(source.indexOf("export function hydrateNetworkModeFromServer"));
    expect(hydration).not.toContain("fetch(");
    expect(hydration).not.toContain("setTimeout");
  });
});
