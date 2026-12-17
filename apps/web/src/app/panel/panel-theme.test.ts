import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isPaletteStorageKey, resolveStoredPaletteForMode } from "../../lib/personalization";

const SRC = join(__dirname, "..", "..");
const read = (path: string) => readFileSync(join(SRC, path), "utf8");
const storeReader = (entries: Record<string, string>) => (key: string) =>
  Object.prototype.hasOwnProperty.call(entries, key) ? entries[key] : null;

describe("panel palette oscillation regression (shell echo can never move the hero)", () => {
  it("never feeds shell-pushed palette values into any forcing path", () => {
    // The frozen v0.2.6 shell re-pushes untagged fazer/theme messages on focus, clicks, and sync
    // carrying whatever the mirror last held - after a mode switch that is the OTHER mode's
    // palette. Adopting it under the current mode is what flipped the hero blue/purple on every
    // click. The panel must have no adoption path left at all.
    const src = read("app/panel/panel-theme.tsx");
    expect(src).not.toContain("useForcedPalette");
    expect(src).not.toContain("event.data.palette");
  });

  it("theme adoption stays live since theme is not mode-scoped and has no competing resolution", () => {
    const src = read("app/panel/panel-theme.tsx");
    expect(src).toContain("useForcedTheme(liveTheme ?? initialTheme)");
  });

  it("the resolved palette stays locked across repeated simulated stale echo pushes", () => {
    // After a Testnet -> Mainnet switch the shell echoes the stale testnet mirror palette on
    // every click. Post-fix the resolution inputs are storage only, so the answer cannot move
    // no matter how often or in what order the echoes arrive.
    const read = storeReader({
      "fazer-palette-mainnet-v1": "base-blue",
      "fazer-palette-testnet-v1": "cyan",
    });
    const staleEchoes = ["cyan", "cyan", "purple", "cyan", "base-blue", "cyan"] as const;
    const resolutions = staleEchoes.map(() => resolveStoredPaletteForMode("mainnet", read));
    expect(new Set(resolutions).size).toBe(1);
    expect(resolutions[0]).toBe("base-blue");
    // And the reverse direction: testnet stays cyan no matter what mainnet-colored echoes carry.
    const testnetResolutions = staleEchoes.map(() => resolveStoredPaletteForMode("testnet", read));
    expect(new Set(testnetResolutions).size).toBe(1);
    expect(testnetResolutions[0]).toBe("cyan");
  });

  it("honours every palette stored under the mode's own key, base-blue included", () => {
    // Cross-mode echo protection comes from the mode-scoped storage keys themselves: only the
    // active mode's key feeds resolution, and every stored pick is a deliberate user choice.
    expect(resolveStoredPaletteForMode("testnet", storeReader({ "fazer-palette-testnet-v1": "base-blue" }))).toBe("base-blue");
  });

  it("storage keys feeding resolution are enumerable for the cross-surface subscription", () => {
    expect(isPaletteStorageKey("fazer-palette-mainnet-v1")).toBe(true);
    expect(isPaletteStorageKey("fazer-palette-testnet-v1")).toBe(true);
    expect(isPaletteStorageKey("fazer-palette-v3")).toBe(true);
    expect(isPaletteStorageKey("fazer:network_mode")).toBe(false);
    expect(isPaletteStorageKey("fazer-toast-position")).toBe(false);
  });

  it("the provider re-resolves on palette storage events so legitimate cross-surface picks propagate", () => {
    // Ignoring the shell echo must not cost live fidelity: a palette picked in the main app
    // writes the same-origin mode-scoped key, and the storage event - not the shell mirror - is
    // what carries it into the open panel.
    const src = read("lib/personalization.tsx");
    expect(src).toContain('window.addEventListener("storage", onStorage)');
    expect(src).toContain("isPaletteStorageKey(event.key)");
  });
});
