import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hydrateNetworkModeFromServer,
  lastNetworkModeLocalWriteAt,
  NETWORK_MODE_STORAGE_KEY,
  readNetworkMode,
  resetNetworkModeHydration,
  setNetworkModeWriteReporter,
  subscribeNetworkMode,
  writeNetworkMode,
} from "./network-mode-client";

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

describe("hydrateNetworkModeFromServer", () => {
  let ls: Storage;

  beforeEach(() => {
    ls = makeMemoryStorage();
    vi.stubGlobal("window", {
      localStorage: ls,
      dispatchEvent: () => true,
      addEventListener: () => {},
      removeEventListener: () => {},
    });
    // Node ships a real BroadcastChannel; keep it out of these tests entirely.
    vi.stubGlobal("BroadcastChannel", undefined);
    resetNetworkModeHydration();
    setNetworkModeWriteReporter(null);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("applies the server preference into localStorage and notifies subscribers", () => {
    ls.setItem(NETWORK_MODE_STORAGE_KEY, "mainnet");
    let notified = 0;
    const unsubscribe = subscribeNetworkMode(() => {
      notified += 1;
    });
    hydrateNetworkModeFromServer("user-1", "testnet", Date.now());
    expect(ls.getItem(NETWORK_MODE_STORAGE_KEY)).toBe("testnet");
    expect(readNetworkMode()).toBe("testnet");
    expect(notified).toBeGreaterThan(0);
    unsubscribe();
  });

  it("applies at most once per user per page load", () => {
    hydrateNetworkModeFromServer("user-1", "testnet", Date.now());
    expect(readNetworkMode()).toBe("testnet");
    // A repeat hydration for the same user - even one carrying a different value - is a no-op,
    // so focus/visibility session revalidations can never clobber a local toggle.
    hydrateNetworkModeFromServer("user-1", "mainnet", Date.now());
    expect(readNetworkMode()).toBe("testnet");
  });

  it("hydrates again when a different account signs in", () => {
    hydrateNetworkModeFromServer("user-1", "testnet", Date.now());
    expect(readNetworkMode()).toBe("testnet");
    hydrateNetworkModeFromServer("user-2", "mainnet", Date.now());
    expect(readNetworkMode()).toBe("mainnet");
  });

  it("never clobbers a local toggle newer than the session fetch", () => {
    ls.setItem(NETWORK_MODE_STORAGE_KEY, "testnet");
    // The /api/me fetch started here, reading the server's stored "testnet"...
    const fetchStartedAt = Date.now() - 500;
    // ...and while it was in flight the user toggled to mainnet locally.
    writeNetworkMode("mainnet");
    hydrateNetworkModeFromServer("user-1", "testnet", fetchStartedAt);
    expect(readNetworkMode()).toBe("mainnet");
  });

  it("applies the server preference when nothing was written locally this page load", () => {
    hydrateNetworkModeFromServer("user-1", "testnet", Date.now());
    expect(readNetworkMode()).toBe("testnet");
  });

  it("a same-value preference applies silently without notifying subscribers", () => {
    ls.setItem(NETWORK_MODE_STORAGE_KEY, "testnet");
    let notified = 0;
    const unsubscribe = subscribeNetworkMode(() => {
      notified += 1;
    });
    hydrateNetworkModeFromServer("user-1", "testnet", Date.now());
    expect(readNetworkMode()).toBe("testnet");
    expect(notified).toBe(0);
    unsubscribe();
  });

  it("is a no-op without a window (server render never writes)", () => {
    vi.stubGlobal("window", undefined);
    hydrateNetworkModeFromServer("user-1", "testnet", Date.now());
    expect(ls.getItem(NETWORK_MODE_STORAGE_KEY)).toBeNull();
  });

  it("respects the configured default when localStorage is empty", () => {
    expect(readNetworkMode()).toBe("mainnet");
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK_MODE", "testnet");
    expect(readNetworkMode()).toBe("testnet");
  });

  it("skips hydration entirely when the extension worker bridges this browser", () => {
    // The content script marks the document; the worker's intent record is fresher than any
    // persisted-preference read, so the server value must not even apply once.
    vi.stubGlobal("document", {
      documentElement: { dataset: { fazerExtensionSync: "1" } },
    });
    ls.setItem(NETWORK_MODE_STORAGE_KEY, "mainnet");
    hydrateNetworkModeFromServer("user-1", "testnet", Date.now());
    expect(readNetworkMode()).toBe("mainnet");
    vi.stubGlobal("document", undefined);
    // Without the marker the same read applies (server authoritative for extension-less browsers).
    resetNetworkModeHydration();
    hydrateNetworkModeFromServer("user-1", "testnet", Date.now());
    expect(readNetworkMode()).toBe("testnet");
  });
});

describe("writeNetworkMode dedupe and intent reporting", () => {
  let ls: Storage;

  beforeEach(() => {
    ls = makeMemoryStorage();
    vi.stubGlobal("window", {
      localStorage: ls,
      dispatchEvent: () => true,
      addEventListener: () => {},
      removeEventListener: () => {},
    });
    vi.stubGlobal("BroadcastChannel", undefined);
    resetNetworkModeHydration();
    setNetworkModeWriteReporter(null);
  });

  afterEach(() => {
    setNetworkModeWriteReporter(null);
    vi.unstubAllGlobals();
  });

  it("a same-value write records the time but never emits, broadcasts, or rewrites storage", () => {
    ls.setItem(NETWORK_MODE_STORAGE_KEY, "testnet");
    let notified = 0;
    const unsubscribe = subscribeNetworkMode(() => {
      notified += 1;
    });
    const setSpy = vi.spyOn(ls, "setItem");
    writeNetworkMode("testnet");
    expect(setSpy).not.toHaveBeenCalled();
    expect(notified).toBe(0);
    expect(lastNetworkModeLocalWriteAt()).toBeGreaterThan(0);
    unsubscribe();
  });

  it("user writes report an intent; remote-applied writes stay silent", () => {
    const reports: string[] = [];
    setNetworkModeWriteReporter((mode) => reports.push(mode));
    writeNetworkMode("testnet");
    expect(reports).toEqual(["testnet"]);
    // A bootstrap/server-applied write must never echo back to the worker as a new intent.
    const clockAfterUserWrite = lastNetworkModeLocalWriteAt();
    writeNetworkMode("mainnet", { remote: true });
    expect(reports).toEqual(["testnet"]);
    // Nor does it move the local write clock: it is not local intent.
    expect(lastNetworkModeLocalWriteAt()).toBe(clockAfterUserWrite);
    expect(readNetworkMode()).toBe("mainnet");
  });

  it("mode-change events carry whether the write was a genuine user intent", () => {
    const details: Array<{ intent?: boolean }> = [];
    vi.stubGlobal("window", {
      localStorage: ls,
      dispatchEvent: (event: Event) => {
        details.push(((event as CustomEvent).detail ?? {}) as { intent?: boolean });
        return true;
      },
      addEventListener: () => {},
      removeEventListener: () => {},
    });
    writeNetworkMode("testnet");
    writeNetworkMode("mainnet", { remote: true });
    expect(details[0]?.intent).toBe(true);
    expect(details[1]?.intent).toBe(false);
  });
});
