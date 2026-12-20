import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  RESUMABLE_DRAWER_TTL_MS,
  clearAllResumableDrawers,
  readResumableDrawer,
  resumableDrawerStorageKey,
  saveResumableDrawer,
} from "./resumable-drawer";

function createMemoryStorage(): Storage {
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

describe("resumable-drawer", () => {
  let sessionStorageMock: Storage;

  beforeEach(() => {
    sessionStorageMock = createMemoryStorage();
    vi.stubGlobal("window", { sessionStorage: sessionStorageMock });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("persists and restores swap and bridge drawers scoped by user, mode, and surface", () => {
    saveResumableDrawer("user-a", "testnet", "bridge", "mobile");
    expect(readResumableDrawer("user-a", "testnet", "mobile")).toBe("bridge");
    expect(readResumableDrawer("user-a", "testnet", "desktop")).toBeNull();
    expect(readResumableDrawer("user-a", "mainnet", "mobile")).toBeNull();
    expect(readResumableDrawer("user-b", "testnet", "mobile")).toBeNull();

    saveResumableDrawer("user-a", "mainnet", "swap", "desktop");
    expect(readResumableDrawer("user-a", "mainnet", "desktop")).toBe("swap");
    expect(readResumableDrawer("user-a", "mainnet", "mobile")).toBeNull();
  });

  it("clears the marker when null is saved", () => {
    saveResumableDrawer("user-a", "mainnet", "swap", "mobile");
    saveResumableDrawer("user-a", "mainnet", null, "mobile");
    expect(readResumableDrawer("user-a", "mainnet", "mobile")).toBeNull();
  });

  it("purges mismatched, malformed, or expired entries immediately", () => {
    const key = resumableDrawerStorageKey("user-a", "mainnet");
    sessionStorageMock.setItem(key, JSON.stringify({ userId: "user-b", mode: "mainnet", drawer: "swap", surface: "mobile", updatedAt: Date.now() }));
    expect(readResumableDrawer("user-a", "mainnet", "mobile")).toBeNull();
    expect(sessionStorageMock.getItem(key)).toBeNull();

    sessionStorageMock.setItem(key, "not-json");
    expect(readResumableDrawer("user-a", "mainnet", "mobile")).toBeNull();
    expect(sessionStorageMock.getItem(key)).toBeNull();

    const oldAt = Date.now() - RESUMABLE_DRAWER_TTL_MS - 1_000;
    sessionStorageMock.setItem(key, JSON.stringify({ userId: "user-a", mode: "mainnet", drawer: "swap", surface: "mobile", updatedAt: oldAt }));
    expect(readResumableDrawer("user-a", "mainnet", "mobile")).toBeNull();
    expect(sessionStorageMock.getItem(key)).toBeNull();
  });

  it("clearAllResumableDrawers removes only resumable drawer keys", () => {
    saveResumableDrawer("user-a", "mainnet", "swap", "mobile");
    saveResumableDrawer("user-b", "testnet", "bridge", "desktop");
    sessionStorageMock.setItem("unrelated-key", "keep-me");
    clearAllResumableDrawers();
    expect(readResumableDrawer("user-a", "mainnet", "mobile")).toBeNull();
    expect(readResumableDrawer("user-b", "testnet", "desktop")).toBeNull();
    expect(sessionStorageMock.getItem("unrelated-key")).toBe("keep-me");
  });
});
