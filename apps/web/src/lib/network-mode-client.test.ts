import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  beginNetworkModeMutation,
  endNetworkModeMutation,
  hydrateNetworkModeFromServer,
  lastNetworkModeLocalWriteAt,
  NETWORK_MODE_STORAGE_KEY,
  networkModeFlipCount,
  networkModeServerHydrationFloorAt,
  readNetworkMode,
  resetNetworkModeHydration,
  SERVER_HYDRATION_INTENT_MARGIN_MS,
  setNetworkModeWorkerIntentProvider,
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

  it("applies the server preference inside extension frames when the worker holds no fresh intent", () => {
    // The stuck-float regression: a partitioned frame whose worker mirror is ancient or empty must
    // converge to the server truth on mount instead of keeping the stale partitioned value.
    vi.stubGlobal("document", {
      documentElement: { dataset: { fazerExtensionSync: "1" } },
    });
    ls.setItem(NETWORK_MODE_STORAGE_KEY, "testnet");
    setNetworkModeWorkerIntentProvider(() => 0);
    hydrateNetworkModeFromServer("user-1", "mainnet", Date.now());
    expect(readNetworkMode()).toBe("mainnet");
    setNetworkModeWorkerIntentProvider(null);
    vi.stubGlobal("document", undefined);
  });

  it("applies the server preference over an ancient worker intent and sets the staleness floor", () => {
    vi.stubGlobal("document", {
      documentElement: { dataset: { fazerExtensionSync: "1" } },
    });
    ls.setItem(NETWORK_MODE_STORAGE_KEY, "testnet");
    const fetchStartedAt = Date.now();
    // The worker's intent is an hour old: the server read necessarily reflects or outlived it.
    setNetworkModeWorkerIntentProvider(() => fetchStartedAt - 3_600_000);
    hydrateNetworkModeFromServer("user-1", "mainnet", fetchStartedAt);
    expect(readNetworkMode()).toBe("mainnet");
    expect(networkModeServerHydrationFloorAt()).toBe(fetchStartedAt);
    setNetworkModeWorkerIntentProvider(null);
    vi.stubGlobal("document", undefined);
  });

  it("skips hydration when the worker intent is too fresh for the server to reflect", () => {
    vi.stubGlobal("document", {
      documentElement: { dataset: { fazerExtensionSync: "1" } },
    });
    ls.setItem(NETWORK_MODE_STORAGE_KEY, "mainnet");
    const fetchStartedAt = Date.now();
    // The user toggled inside an extension surface two seconds ago: the persist PUT may still be
    // in flight, so the server value is stale and the worker push owns convergence instead.
    setNetworkModeWorkerIntentProvider(() => fetchStartedAt - 2_000);
    hydrateNetworkModeFromServer("user-1", "testnet", fetchStartedAt);
    expect(readNetworkMode()).toBe("mainnet");
    expect(networkModeServerHydrationFloorAt()).toBe(0);
    setNetworkModeWorkerIntentProvider(null);
    vi.stubGlobal("document", undefined);
  });

  it("hydrates when the worker intent ages past the reflection margin", () => {
    vi.stubGlobal("document", {
      documentElement: { dataset: { fazerExtensionSync: "1" } },
    });
    ls.setItem(NETWORK_MODE_STORAGE_KEY, "mainnet");
    const fetchStartedAt = Date.now();
    setNetworkModeWorkerIntentProvider(() => fetchStartedAt - SERVER_HYDRATION_INTENT_MARGIN_MS - 1);
    hydrateNetworkModeFromServer("user-1", "testnet", fetchStartedAt);
    expect(readNetworkMode()).toBe("testnet");
    setNetworkModeWorkerIntentProvider(null);
    vi.stubGlobal("document", undefined);
  });

  it("without the extension marker the server value applies regardless of any worker clock", () => {
    ls.setItem(NETWORK_MODE_STORAGE_KEY, "mainnet");
    const fetchStartedAt = Date.now();
    setNetworkModeWorkerIntentProvider(() => fetchStartedAt - 2_000);
    hydrateNetworkModeFromServer("user-1", "testnet", fetchStartedAt);
    expect(readNetworkMode()).toBe("testnet");
    setNetworkModeWorkerIntentProvider(null);
  });

  it("a same-value hydration does not raise the staleness floor", () => {
    vi.stubGlobal("document", {
      documentElement: { dataset: { fazerExtensionSync: "1" } },
    });
    ls.setItem(NETWORK_MODE_STORAGE_KEY, "testnet");
    setNetworkModeWorkerIntentProvider(() => 0);
    hydrateNetworkModeFromServer("user-1", "testnet", Date.now());
    expect(networkModeServerHydrationFloorAt()).toBe(0);
    setNetworkModeWorkerIntentProvider(null);
    vi.stubGlobal("document", undefined);
  });

  it("resetNetworkModeHydration clears the staleness floor", () => {
    vi.stubGlobal("document", {
      documentElement: { dataset: { fazerExtensionSync: "1" } },
    });
    ls.setItem(NETWORK_MODE_STORAGE_KEY, "testnet");
    const fetchStartedAt = Date.now();
    setNetworkModeWorkerIntentProvider(() => 0);
    hydrateNetworkModeFromServer("user-1", "mainnet", fetchStartedAt);
    expect(networkModeServerHydrationFloorAt()).toBe(fetchStartedAt);
    resetNetworkModeHydration();
    expect(networkModeServerHydrationFloorAt()).toBe(0);
    setNetworkModeWorkerIntentProvider(null);
    vi.stubGlobal("document", undefined);
  });

  it("applies the server value as an authoritative intent-carrying write", () => {
    // Regression pin for the extension clobber: the content script arms its staleness guard only
    // on intent-carrying mode-changed events. A hydration landing as a plain remote write leaves
    // that guard at zero, where the worker's adoption path accepts any stale push unconditionally
    // and rewrites localStorage to the worker's outdated mode - the post-setup testnet landing.
    ls.setItem(NETWORK_MODE_STORAGE_KEY, "testnet");
    const events: Array<{ intent?: unknown; at?: unknown }> = [];
    vi.stubGlobal("window", {
      localStorage: ls,
      dispatchEvent: (event: Event) => {
        if (event.type === "fazer:network-mode-changed") {
          events.push((event as CustomEvent<{ intent?: unknown; at?: unknown }>).detail ?? {});
        }
        return true;
      },
      addEventListener: () => {},
      removeEventListener: () => {},
    });
    hydrateNetworkModeFromServer("user-1", "mainnet", Date.now());
    expect(events.length).toBeGreaterThan(0);
    expect(events[0]?.intent).toBe(true);
  });

  it("moves the local-write clock so staleness guards treat hydration as the newest write", () => {
    ls.setItem(NETWORK_MODE_STORAGE_KEY, "testnet");
    expect(lastNetworkModeLocalWriteAt()).toBe(0);
    const before = Date.now();
    hydrateNetworkModeFromServer("user-1", "mainnet", Date.now());
    expect(lastNetworkModeLocalWriteAt()).toBeGreaterThanOrEqual(before);
  });

  it("reports the hydrated value through the write reporter so the worker converges", () => {
    ls.setItem(NETWORK_MODE_STORAGE_KEY, "testnet");
    const reported: string[] = [];
    setNetworkModeWriteReporter((mode) => {
      reported.push(mode);
    });
    hydrateNetworkModeFromServer("user-1", "mainnet", Date.now());
    expect(reported).toEqual(["mainnet"]);
    setNetworkModeWriteReporter(null);
  });

  it("a same-value hydration stays silent: no reporter, no clock movement", () => {
    // Only a differing hydration may carry intent: re-stamping on a matching preference would
    // re-arm the worker convergence machinery on every sign-in for nothing.
    ls.setItem(NETWORK_MODE_STORAGE_KEY, "mainnet");
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK_MODE", "mainnet");
    const reported: string[] = [];
    setNetworkModeWriteReporter((mode) => {
      reported.push(mode);
    });
    hydrateNetworkModeFromServer("user-1", "mainnet", Date.now());
    expect(reported).toEqual([]);
    expect(lastNetworkModeLocalWriteAt()).toBe(0);
    setNetworkModeWriteReporter(null);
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
