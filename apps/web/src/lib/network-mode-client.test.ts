import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  beginNetworkModeMutation,
  endNetworkModeMutation,
  hydrateNetworkModeFromServer,
  lastNetworkModeLocalWriteAt,
  NETWORK_MODE_STORAGE_KEY,
  networkModeFlipCount,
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

  it("a same-value write is fully inert: no emit, no broadcast, no storage write, no clock", () => {
    ls.setItem(NETWORK_MODE_STORAGE_KEY, "testnet");
    let notified = 0;
    const unsubscribe = subscribeNetworkMode(() => {
      notified += 1;
    });
    const setSpy = vi.spyOn(ls, "setItem");
    writeNetworkMode("testnet");
    expect(setSpy).not.toHaveBeenCalled();
    expect(notified).toBe(0);
    // A redundant write carries no new intent, so it must not inflate the freshness clock either:
    // otherwise stale same-value writes would block legitimate remote convergence forever.
    expect(lastNetworkModeLocalWriteAt()).toBe(0);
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

describe("mode ping-pong regression (production 16:41:21Z oscillation)", () => {
  let ls: Storage;

  beforeEach(() => {
    ls = makeMemoryStorage();
    vi.useFakeTimers();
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
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("a rapid toggle plus a storm of alternating stale echoes converges with no oscillation", () => {
    ls.setItem(NETWORK_MODE_STORAGE_KEY, "mainnet");
    const flipsBefore = networkModeFlipCount();
    // The user clicks testnet; the mutation lock is what the real toggle flow takes out.
    beginNetworkModeMutation();
    writeNetworkMode("testnet");
    expect(readNetworkMode()).toBe("testnet");

    // The echo storm: worker pushes and storage echoes carrying the stale pre-toggle mode rain in
    // every ~30ms exactly like production. Every single one must be dropped while locked.
    for (let i = 0; i < 20; i += 1) {
      writeNetworkMode("mainnet", { remote: true });
      vi.advanceTimersByTime(30);
      writeNetworkMode("testnet", { remote: true });
    }
    expect(readNetworkMode()).toBe("testnet");
    // Exactly one flip ever happened: the user's own write. Zero oscillation.
    expect(networkModeFlipCount() - flipsBefore).toBe(1);

    // The persist lands; the settle window drains the echoes still in flight.
    endNetworkModeMutation();
    vi.advanceTimersByTime(1_600);
    // A genuinely newer convergence push afterwards still applies: nothing legitimate is lost.
    writeNetworkMode("mainnet", { remote: true });
    expect(readNetworkMode()).toBe("mainnet");
  });

  it("the flip breaker starves an unlocked alternating echo storm after two flips per window", () => {
    ls.setItem(NETWORK_MODE_STORAGE_KEY, "mainnet");
    const flipsBefore = networkModeFlipCount();
    // No mutation lock this time (echoes attacking outside any user gesture): the breaker alone
    // must cap sustained alternating remote writes instead of amplifying them.
    for (let i = 0; i < 12; i += 1) {
      writeNetworkMode(i % 2 === 0 ? "testnet" : "mainnet", { remote: true });
      vi.advanceTimersByTime(80);
    }
    // 12 alternating writes inside ~1s: at most two flips land inside the window, the rest starve.
    expect(networkModeFlipCount() - flipsBefore).toBeLessThanOrEqual(2);
    // Once the storm stops and the window drains, convergence resumes immediately.
    vi.advanceTimersByTime(1_100);
    writeNetworkMode("testnet", { remote: true });
    writeNetworkMode("mainnet", { remote: true });
    expect(readNetworkMode()).toBe("mainnet");
  });

  it("legitimate rapid convergence - a user flip then one remote follow-up - is never blocked", () => {
    ls.setItem(NETWORK_MODE_STORAGE_KEY, "mainnet");
    writeNetworkMode("testnet");
    expect(readNetworkMode()).toBe("testnet");
    // The cross-surface follow-up inside the same second must pass: it is what real convergence
    // looks like, and blocking it would strand surfaces on the old mode.
    writeNetworkMode("mainnet", { remote: true });
    expect(readNetworkMode()).toBe("mainnet");
  });

  it("a redundant same-value write reports no intent and moves no clock", () => {
    ls.setItem(NETWORK_MODE_STORAGE_KEY, "testnet");
    const reported: string[] = [];
    setNetworkModeWriteReporter((mode) => {
      reported.push(mode);
    });
    const writeAtBefore = lastNetworkModeLocalWriteAt();
    writeNetworkMode("testnet");
    writeNetworkMode("testnet");
    expect(reported).toEqual([]);
    expect(lastNetworkModeLocalWriteAt()).toBe(writeAtBefore);
    // A real change still reports exactly once.
    writeNetworkMode("mainnet");
    expect(reported).toEqual(["mainnet"]);
  });

  it("remote applications never report back to the bridge - the echo channel stays one-way", () => {
    ls.setItem(NETWORK_MODE_STORAGE_KEY, "mainnet");
    const reported: string[] = [];
    setNetworkModeWriteReporter((mode) => {
      reported.push(mode);
    });
    writeNetworkMode("testnet", { remote: true });
    writeNetworkMode("mainnet", { remote: true });
    expect(reported).toEqual([]);
  });
});
