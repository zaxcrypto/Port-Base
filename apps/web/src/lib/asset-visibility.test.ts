import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assetVisibilityKeyForAsset,
  assetVisibilityKeyForChain,
  clearHiddenAssetsForActiveUser,
  isAssetHiddenKey,
  isVisibilityLocked,
  resolveAssetVisibility,
  toggleAssetVisibility,
} from "@/lib/asset-visibility";
import { resetActiveUserGuardForTest, setActiveUserIdInternal } from "@/lib/active-user";

/**
 * The visibility store is the portfolio's privacy gate: hidden assets must persist per user,
 * never leak across accounts, and the settlement asset must stay pinned no matter what.
 */
function makeMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

describe("asset visibility store", () => {
  let ls: Storage;

  beforeEach(() => {
    ls = makeMemoryStorage();
    const events = new EventTarget();
    vi.stubGlobal("window", {
      localStorage: ls,
      dispatchEvent: (event: Event) => events.dispatchEvent(event),
      addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events),
    });
    vi.stubGlobal("localStorage", ls);
    resetActiveUserGuardForTest();
    setActiveUserIdInternal("user-a");
  });

  afterEach(() => {
    resetActiveUserGuardForTest();
    vi.unstubAllGlobals();
  });

  it("defaults every asset to visible", () => {
    expect(isAssetHiddenKey(assetVisibilityKeyForAsset("TSLAc"))).toBe(false);
    expect(isAssetHiddenKey(assetVisibilityKeyForChain("solana"))).toBe(false);
  });

  it("toggles hide and show for an asset", () => {
    const key = assetVisibilityKeyForAsset("TSLAc");
    toggleAssetVisibility(key);
    expect(isAssetHiddenKey(key)).toBe(true);
    toggleAssetVisibility(key);
    expect(isAssetHiddenKey(key)).toBe(false);
  });

  it("keeps the settlement asset pinned: USDC can never be hidden", () => {
    const key = assetVisibilityKeyForAsset("USDC");
    expect(isVisibilityLocked(key)).toBe(true);
    toggleAssetVisibility(key);
    expect(isAssetHiddenKey(key)).toBe(false);
  });

  it("normalizes asset symbols and chain ids into distinct namespaces", () => {
    expect(assetVisibilityKeyForAsset("tsla")).toBe("asset:TSLA");
    expect(assetVisibilityKeyForChain("SOLANA")).toBe("chain:solana");
    expect(assetVisibilityKeyForAsset("arc")).not.toBe(assetVisibilityKeyForChain("arc"));
  });

  it("scopes hidden assets per user so accounts never share preferences", () => {
    const key = assetVisibilityKeyForAsset("NVDAc");
    toggleAssetVisibility(key);
    expect(isAssetHiddenKey(key)).toBe(true);
    setActiveUserIdInternal("user-b");
    expect(isAssetHiddenKey(key)).toBe(false);
    setActiveUserIdInternal("user-a");
    expect(isAssetHiddenKey(key)).toBe(true);
  });

  it("clears only the active user's hidden set", () => {
    const key = assetVisibilityKeyForAsset("METAc");
    toggleAssetVisibility(key);
    clearHiddenAssetsForActiveUser();
    expect(isAssetHiddenKey(key)).toBe(false);
  });
});

describe("tri-state catalog defaults and user overrides", () => {
  let ls: Storage;

  beforeEach(() => {
    ls = makeMemoryStorage();
    const events = new EventTarget();
    vi.stubGlobal("window", {
      localStorage: ls,
      dispatchEvent: (event: Event) => events.dispatchEvent(event),
      addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events),
    });
    vi.stubGlobal("localStorage", ls);
    resetActiveUserGuardForTest();
    setActiveUserIdInternal("user-a");
  });

  afterEach(() => {
    resetActiveUserGuardForTest();
    vi.unstubAllGlobals();
  });

  it("Tier 1 assets resolve visible by default, Tier 2/3 hidden by default", () => {
    // No explicit preference stored: the catalog default decides.
    expect(resolveAssetVisibility(assetVisibilityKeyForAsset("TSLAc"), true)).toBe(true);
    expect(resolveAssetVisibility(assetVisibilityKeyForAsset("IVVc"), false)).toBe(false);
    expect(resolveAssetVisibility(assetVisibilityKeyForAsset("ZZZc"), false)).toBe(false);
  });

  it("hiding a default-on Tier 1 stock persists across re-reads", () => {
    const key = assetVisibilityKeyForAsset("TSLAc");
    toggleAssetVisibility(key, true);
    expect(resolveAssetVisibility(key, true)).toBe(false);
    // A fresh read (new parse of the same stored blob) must keep the explicit override.
    expect(resolveAssetVisibility(key, true)).toBe(false);
  });

  it("showing a default-off Tier 2 ETF persists and wins over the catalog default", () => {
    const key = assetVisibilityKeyForAsset("IVVc");
    toggleAssetVisibility(key, false);
    expect(resolveAssetVisibility(key, false)).toBe(true);
  });

  it("toggling a default-off asset twice returns it to the catalog default state", () => {
    const key = assetVisibilityKeyForAsset("IVVc");
    toggleAssetVisibility(key, false);
    expect(resolveAssetVisibility(key, false)).toBe(true);
    toggleAssetVisibility(key, false);
    expect(resolveAssetVisibility(key, false)).toBe(false);
  });

  it("migrates legacy bare-ticker hidden keys to canonical form", () => {
    // Simulate a pre-canonical stored blob: bare TSLA and legacy SPACEX keys.
    ls.setItem("fazer:u:user-a:hidden-assets", JSON.stringify({ hidden: ["asset:TSLA", "asset:SPACEX"], shown: [] }));
    expect(isAssetHiddenKey(assetVisibilityKeyForAsset("TSLAc"))).toBe(true);
    expect(isAssetHiddenKey(assetVisibilityKeyForAsset("SPCXc"))).toBe(true);
  });

  it("migrates the legacy bare-array shape too", () => {
    ls.setItem("fazer:u:user-a:hidden-assets", JSON.stringify(["asset:TSLA"]));
    expect(isAssetHiddenKey(assetVisibilityKeyForAsset("TSLAc"))).toBe(true);
  });
});
