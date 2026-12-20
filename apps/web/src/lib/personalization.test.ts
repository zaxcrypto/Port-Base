import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  COLOR_PALETTES,
  defaultPaletteForMode,
  palettesForMode,
  resolveModeScopedForce,
  resolveStoredPaletteForMode,
  type ColorPalette,
} from "./personalization";

const SRC = join(__dirname, "..");
const read = (path: string) => readFileSync(join(SRC, path), "utf8");
const storeReader = (entries: Record<string, string>) => (key: string) =>
  Object.prototype.hasOwnProperty.call(entries, key) ? entries[key] : null;

describe("defaultPaletteForMode", () => {
  it("defaults mainnet to Base Blue and testnet to Arc Cyan", () => {
    expect(defaultPaletteForMode("mainnet")).toBe("base-blue");
    expect(defaultPaletteForMode("testnet")).toBe("cyan");
  });
});

describe("palettesForMode", () => {
  it("offers Base Blue first on mainnet with all 8 palettes", () => {
    const ids = palettesForMode("mainnet").map((p) => p.id);
    expect(ids).toEqual(["base-blue", "cyan", "purple", "blue", "red", "green", "brown", "mono"]);
    const base = palettesForMode("mainnet")[0];
    expect(base.label).toBe("Base Blue");
    expect(base.dotColor).toBe("#0000FF");
    expect(COLOR_PALETTES).toHaveLength(8);
  });

  it("offers all 8 palettes on testnet too, Base Blue included", () => {
    const ids = palettesForMode("testnet").map((p) => p.id);
    expect(ids).toEqual(["base-blue", "cyan", "purple", "blue", "red", "green", "brown", "mono"]);
  });
});

describe("resolveStoredPaletteForMode", () => {
  it("defaults to base-blue on mainnet when unset", () => {
    expect(resolveStoredPaletteForMode("mainnet", storeReader({}))).toBe("base-blue");
  });

  it("reads the mainnet-scoped key and rejects other-mode palettes", () => {
    expect(
      resolveStoredPaletteForMode("mainnet", storeReader({ "fazer-palette-mainnet-v1": "purple" })),
    ).toBe("purple");
    // A testnet-scoped value must never leak into mainnet.
    expect(
      resolveStoredPaletteForMode("mainnet", storeReader({ "fazer-palette-testnet-v1": "red" })),
    ).toBe("base-blue");
  });

  it("defaults to cyan on testnet when unset", () => {
    expect(resolveStoredPaletteForMode("testnet", storeReader({}))).toBe("cyan");
  });

  it("reads the testnet-scoped key and falls back to legacy fazer-palette-v3", () => {
    expect(
      resolveStoredPaletteForMode("testnet", storeReader({ "fazer-palette-testnet-v1": "green" })),
    ).toBe("green");
    expect(
      resolveStoredPaletteForMode("testnet", storeReader({ "fazer-palette-v3": "brown" })),
    ).toBe("brown");
    // Legacy only applies on testnet, and only when valid there.
    expect(
      resolveStoredPaletteForMode("mainnet", storeReader({ "fazer-palette-v3": "brown" })),
    ).toBe("base-blue");
  });

  it("honours base-blue stored for testnet and ignores invalid values", () => {
    expect(
      resolveStoredPaletteForMode("testnet", storeReader({ "fazer-palette-testnet-v1": "base-blue" })),
    ).toBe("base-blue");
    expect(
      resolveStoredPaletteForMode("testnet", storeReader({ "fazer-palette-v3": "base-blue" })),
    ).toBe("base-blue");
    expect(
      resolveStoredPaletteForMode("mainnet", storeReader({ "fazer-palette-mainnet-v1": "neon" as ColorPalette })),
    ).toBe("base-blue");
  });
});

describe("Base Blue source guards", () => {
  it("globals.css defines the flat #0000ff tokens for light and dark", () => {
    const css = read("app/globals.css");
    const light = css.slice(css.indexOf('[data-palette="base-blue"] {'));
    expect(light).toContain("--primary: #0000ff");
    expect(light).toContain("--dot-deep: #0000a8");
    expect(css).toContain(".dark[data-palette=\"base-blue\"]");
    expect(css).toContain('[data-palette="base-blue"] .bg-theme-hero');
    expect(css).toContain('[data-palette="base-blue"] .wallet-hero-map');
    // Arc Cyan and the shared :root tokens stay untouched.
    expect(css).toContain('[data-palette="cyan"]');
    expect(css).toContain(".dark[data-palette=\"cyan\"]");
  });

  it("layout.tsx stamps the mode-scoped palette before first paint", () => {
    const layout = read("app/layout.tsx");
    expect(layout).toContain('data-palette="base-blue"');
    expect(layout).toContain("<head>");
    expect(layout).toContain("fazer:network_mode");
    expect(layout).toContain("fazer-palette-mainnet-v1");
    expect(layout).toContain("fazer-palette-testnet-v1");
    expect(layout).toContain('"base-blue"');
    // Both boot scripts must accept base-blue on testnet and fall back to localStorage when
    // ?palette= is absent on active surfaces (e.g. ?surface=telegram).
    expect(layout).not.toContain('var valid=["cyan","purple","blue","red","green","brown","mono"];');
    expect(layout).toContain("if(active&&validAll.indexOf(pal)>=0)");
  });

  it("panel-theme.tsx accepts base-blue", () => {
    const panel = read("app/panel/panel-theme.tsx");
    expect(panel).toContain('"base-blue"');
  });

  it("personalization subscribes to network mode for instant re-scoping", () => {
    const src = read("lib/personalization.tsx");
    expect(src).toContain("useNetworkMode()");
    expect(src).toContain("resolveStoredPaletteForMode(networkMode)");
    expect(src).toContain("fazer-palette-mainnet-v1");
    expect(src).toContain("fazer-palette-testnet-v1");
  });

  it("wires the world-map hero image to the screen-blend override on pure blue", () => {
    // mix-blend-soft-light cannot modulate #0000ff at all (its red and green channels are
    // exactly zero), so the hero dots vanish unless the wallet-hero-map override wins.
    const walletHero = read("app/(app)/wallet/wallet-hero-card.tsx");
    const panelCompact = read("app/panel/panel-compact.tsx");
    expect(walletHero).toContain("wallet-hero-map");
    expect(panelCompact).toContain("wallet-hero-map");
    const css = read("app/globals.css");
    const override = css.slice(css.indexOf('[data-palette="base-blue"] .wallet-hero-map'));
    expect(override).toContain("mix-blend-mode: screen");
    expect(override).toContain("mask-image");
  });

  it("stamps data-palette synchronously and self-heals external drift", () => {
    // The provider is the single post-hydration writer. A passive useEffect let the
    // attribute lag a frame and, worse, could never re-fire while activePalette was
    // unchanged - so any non-React writer (or a stale write between equal commits)
    // left data-palette stuck on the wrong palette until reload.
    const src = read("lib/personalization.tsx");
    expect(src).toContain("useLayoutEffect(() => {");
    expect(src).toContain('root.setAttribute("data-palette", activePalette)');
    expect(src).toContain("MutationObserver");
    expect(src).toContain('attributeFilter: ["data-palette"]');
    expect(src).toContain("activePaletteRef.current");
    expect(src).not.toContain("useEffect(() => {\n    try {\n      document.documentElement.setAttribute(\"data-palette\"");
  });
});

describe("resolveModeScopedForce (panel hero regression)", () => {
  it("applies a shell force only under the mode it arrived in", () => {
    // The side panel boots with ?palette=base-blue while on mainnet: the force pins mainnet's
    // hero as intended.
    expect(resolveModeScopedForce({ palette: "base-blue", mode: "mainnet" }, "mainnet")).toBe("base-blue");
  });

  it("drops the force the moment the network mode flips, so the hero re-themes reactively", () => {
    // Regression for the stuck Base Blue hero: after switching to testnet the boot-stamped
    // mainnet force must lapse in the SAME render cycle, letting the mode-scoped resolution
    // (Arc Cyan default) own the palette instead of pinning until panel reopen.
    expect(resolveModeScopedForce({ palette: "base-blue", mode: "mainnet" }, "testnet")).toBeUndefined();
    expect(resolveModeScopedForce({ palette: "cyan", mode: "testnet" }, "mainnet")).toBeUndefined();
  });

  it("re-applies the force on flip-back, matching the shell's intent for that mode", () => {
    expect(resolveModeScopedForce({ palette: "base-blue", mode: "mainnet" }, "mainnet")).toBe("base-blue");
  });

  it("passes through an absent force untouched", () => {
    expect(resolveModeScopedForce(undefined, "mainnet")).toBeUndefined();
    expect(resolveModeScopedForce(undefined, "testnet")).toBeUndefined();
  });

  it("keeps the force callback referentially stable so a mode flip cannot re-pin the stale palette", () => {
    // If forcePalette were recreated per render, useForcedPalette's effect would re-fire on the
    // mode switch itself and stamp the old palette under the new mode - self-defeating the
    // scoping. It must be a stable useCallback reading the mode through a ref.
    const src = read("lib/personalization.tsx");
    expect(src).toContain("useCallback((next: ColorPalette | undefined)");
    expect(src).toContain("mode: readNetworkMode()");
    expect(src).toContain("resolveModeScopedForce(forcedPaletteState, networkMode)");
  });

  it("preserves chosen palettes across client-state resets and guards mirror adoption to iframes", () => {
    const resetSrc = read("lib/client-state-reset.ts");
    expect(resetSrc).toContain('"fazer-palette-mainnet-v1"');
    expect(resetSrc).toContain('"fazer-palette-testnet-v1"');
    expect(resetSrc).toContain('"fazer-palette-v3"');
    expect(resetSrc).toContain('"fazer-toast-position"');

    const providerSrc = read("lib/personalization.tsx");
    expect(providerSrc).toContain("window.top !== window.self");
    expect(providerSrc).toContain("resolveStoredPaletteForMode(readNetworkMode())");
  });
});
