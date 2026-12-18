import { afterEach, describe, expect, it, vi } from "vitest";
import {
  extensionFetch,
  extensionBridgePreferProxy,
  getExtensionBootstrapState,
  initExtensionBridge,
  isProxyableApiPath,
  resetExtensionBridgeForTests,
} from "./extension-bridge";
import { isAuthLatched } from "./auth-latch";
import { readNetworkMode, subscribeNetworkMode } from "./network-mode-client";

// The bridge only talks to the pinned extension origin - pin the test ID used throughout.
process.env.FAZER_EXTENSION_IDS = "abcdefghijklmnopabcdefghijklmnop";

describe("extension-bridge handshake and first-party proxy fallback", () => {
  afterEach(() => {
    resetExtensionBridgeForTests();
    vi.restoreAllMocks();
    Reflect.deleteProperty(globalThis, "window");
  });

  it("completes FAZER_IFRAME_READY -> FAZER_BOOTSTRAP_STATE handshake, syncs networkMode, and proxies 401 calls", async () => {
    const posted: Array<{ data: unknown; origin: string }> = [];
    const listeners = new Set<(event: MessageEvent) => void>();
    const storage = new Map<string, string>();
    const parentWin = {
      postMessage: (data: unknown, origin: string) => {
        posted.push({ data, origin });
      },
    };
    const fakeWindow = {
      parent: parentWin,
      location: { ancestorOrigins: ["chrome-extension://abcdefghijklmnopabcdefghijklmnop"] },
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
      },
      addEventListener: (type: string, fn: (event: MessageEvent) => void) => {
        if (type === "message") listeners.add(fn);
      },
      removeEventListener: (type: string, fn: (event: MessageEvent) => void) => {
        if (type === "message") listeners.delete(fn);
      },
      dispatchEvent: () => true,
    };
    Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: fakeWindow });

    initExtensionBridge();
    expect(posted[0]).toEqual({ data: { type: "fazer/iframe-ready" }, origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop" });

    const bootstrapState = {
      auth: { authenticated: true, userId: "user_1", handle: "zax", email: "zax@fazer.pro", checkedAt: 100 },
      appLock: { locked: false, lockedAt: null, updatedAt: 0 },
      networkMode: "testnet",
      theme: { mode: "dark", palette: "cyan" },
      wallets: {
        mainnet: null,
        testnet: {
          balancesByChain: { arc: 9334 },
          totalUsdc: "9334.00",
          defaultChain: "arc",
          address: "0xabc",
          fetchedAt: 100,
          etag: 'W/"1"',
        },
      },
      etag: 'W/"1"',
      revision: 2,
      updatedAt: 100,
    };

    for (const listener of listeners) {
      listener({
        source: parentWin,
        origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
        data: { type: "fazer/bootstrap-state", state: bootstrapState },
      } as MessageEvent);
    }

    expect(getExtensionBootstrapState()?.wallets.testnet?.totalUsdc).toBe("9334.00");
    expect(readNetworkMode()).toBe("testnet");
    expect(extensionBridgePreferProxy()).toBe(true);

    const fetchSpy = vi.fn();
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: fetchSpy });

    const promise = extensionFetch("/api/wallet", { method: "GET" });
    const reqMsg = posted.find(
      (entry) => typeof entry.data === "object" && (entry.data as { type?: string }).type === "fazer/api-proxy/request",
    )!.data as { requestId: string; path: string };
    expect(reqMsg.path).toBe("/api/wallet");

    for (const listener of listeners) {
      listener({
        source: parentWin,
        origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
        data: {
          type: "fazer/api-proxy/response",
          requestId: reqMsg.requestId,
          ok: true,
          status: 200,
          data: { wallet: { address: "0xabc", blockchain: "ARC-TESTNET", balance: "9334.00" } },
          etag: 'W/"2"',
        },
      } as MessageEvent);
    }

    const res = await promise;
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ wallet: { address: "0xabc", blockchain: "ARC-TESTNET", balance: "9334.00" } });

    const answerProxy = async (path: string, method: string, promise: Promise<Response>, data: unknown, status = 200) => {
      const req = [...posted].reverse().find(
        (entry) =>
          typeof entry.data === "object" &&
          (entry.data as { type?: string; path?: string; method?: string }).type === "fazer/api-proxy/request" &&
          (entry.data as { path?: string }).path === path &&
          (entry.data as { method?: string }).method === method,
      )!.data as { requestId: string };
      for (const listener of listeners) {
        listener({
          source: parentWin,
          origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
          data: { type: "fazer/api-proxy/response", requestId: req.requestId, ok: status < 400, status, data, etag: null },
        } as MessageEvent);
      }
      return promise;
    };

    const pinRes = await answerProxy(
      "/api/pin/verify",
      "POST",
      extensionFetch("/api/pin/verify", { method: "POST" }),
      { verified: true },
    );
    expect(pinRes.status).toBe(200);

    for (const listener of listeners) {
      listener({
        source: parentWin,
        origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
        data: {
          type: "fazer/bootstrap-state",
          state: {
            ...bootstrapState,
            appLock: { locked: true, lockedAt: 200, updatedAt: 200 },
            revision: 3,
            updatedAt: 200,
          },
        },
      } as MessageEvent);
    }

    const statusRes = await answerProxy(
      "/api/security/app-lock/status",
      "GET",
      extensionFetch("/api/security/app-lock/status", { method: "GET" }),
      { locked: true },
    );
    expect(statusRes.status).toBe(200);
    const verifyRes = await answerProxy(
      "/api/security/app-lock/verify",
      "POST",
      extensionFetch("/api/security/app-lock/verify", { method: "POST" }),
      { unlocked: true },
    );
    expect(verifyRes.status).toBe(200);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("ignores bootstrap state and proxy responses from any non-pinned extension origin", async () => {
    const FOREIGN = "chrome-extension://pppponmlkjihgfedpppponmlkjihgfed";
    const posted: Array<{ data: unknown; origin: string }> = [];
    const listeners = new Set<(event: MessageEvent) => void>();
    const parentWin = {
      postMessage: (data: unknown, origin: string) => {
        posted.push({ data, origin });
      },
    };
    const fakeWindow = {
      parent: parentWin,
      location: { ancestorOrigins: [FOREIGN] },
      localStorage: {
        getItem: () => null,
        setItem: () => {},
      },
      addEventListener: (type: string, fn: (event: MessageEvent) => void) => {
        if (type === "message") listeners.add(fn);
      },
      removeEventListener: (type: string, fn: (event: MessageEvent) => void) => {
        if (type === "message") listeners.delete(fn);
      },
      dispatchEvent: () => true,
    };
    Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: fakeWindow });

    // A frame whose only extension ancestor is foreign is not an extension frame at all: no handshake.
    initExtensionBridge();
    expect(posted).toEqual([]);

    // And even when a message claims to carry bootstrap state, a foreign origin never lands it.
    for (const listener of listeners) {
      listener({
        source: parentWin,
        origin: FOREIGN,
        data: {
          type: "fazer/bootstrap-state",
          state: {
            auth: { authenticated: true, userId: "attacker", handle: null, email: null, checkedAt: 1 },
            appLock: { locked: false, lockedAt: null, updatedAt: 0 },
            networkMode: "testnet",
            theme: { mode: "dark", palette: "cyan" },
            wallets: { mainnet: null, testnet: null },
            etag: null,
            revision: 1,
            updatedAt: 1,
          },
        },
      } as MessageEvent);
    }
    expect(getExtensionBootstrapState()).toBeNull();
  });

  it("routes allowlisted POST mutations directly through the proxy and preserves backend 503 JSON errors on 401 fallback", async () => {
    const posted: Array<{ data: unknown; origin: string }> = [];
    const listeners = new Set<(event: MessageEvent) => void>();
    const storage = new Map<string, string>();
    const parentWin = {
      postMessage: (data: unknown, origin: string) => {
        posted.push({ data, origin });
      },
    };
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: {
        parent: parentWin,
        location: { ancestorOrigins: ["chrome-extension://abcdefghijklmnopabcdefghijklmnop"] },
        localStorage: {
          getItem: (key: string) => storage.get(key) ?? null,
          setItem: (key: string, value: string) => storage.set(key, value),
        },
        addEventListener: (type: string, fn: (event: MessageEvent) => void) => {
          if (type === "message") listeners.add(fn);
        },
        removeEventListener: (type: string, fn: (event: MessageEvent) => void) => {
          if (type === "message") listeners.delete(fn);
        },
        dispatchEvent: () => true,
      },
    });

    initExtensionBridge();
    for (const listener of listeners) {
      listener({
        source: parentWin,
        origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
        data: {
          type: "fazer/bootstrap-state",
          state: {
            auth: { authenticated: true, userId: "user_1", handle: "zax", email: "zax@fazer.pro", checkedAt: 100 },
            appLock: { locked: false, lockedAt: null, updatedAt: 0 },
            networkMode: "testnet",
            theme: { mode: "dark", palette: "cyan" },
            wallets: { mainnet: null, testnet: null },
            etag: null,
            revision: 1,
            updatedAt: 100,
          },
        },
      } as MessageEvent);
    }

    const fetchSpy = vi.fn();
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: fetchSpy });

    const createPromise = extensionFetch("/api/verify/intents", {
      method: "POST",
      headers: { "content-type": "application/json", "x-fazer-network-mode": "testnet" },
      body: JSON.stringify({ channel: "extension", recipientPlatform: "x", recipientHandleOrAddress: "alice", amount: "1" }),
    });
    const createReq = posted.find(
      (entry) =>
        typeof entry.data === "object" &&
        (entry.data as { type?: string; path?: string }).type === "fazer/api-proxy/request" &&
        (entry.data as { path?: string }).path === "/api/verify/intents",
    )!.data as { requestId: string; method: string; headers: Record<string, string>; body: string };
    expect(createReq.method).toBe("POST");
    expect(createReq.headers["x-fazer-network-mode"]).toBe("testnet");
    expect(JSON.parse(createReq.body)).toMatchObject({ amount: "1", recipientHandleOrAddress: "alice" });

    for (const listener of listeners) {
      listener({
        source: parentWin,
        origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
        data: {
          type: "fazer/api-proxy/response",
          requestId: createReq.requestId,
          ok: true,
          status: 200,
          data: { intentId: "vi_123", expiresAt: "2026-12-01T00:00:00Z" },
          etag: null,
        },
      } as MessageEvent);
    }
    const createRes = await createPromise;
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(createRes.status).toBe(200);
    expect(await createRes.json()).toEqual({ intentId: "vi_123", expiresAt: "2026-12-01T00:00:00Z" });

    // Even if bootstrap was signed-out / locked and fetch returns 401 first, a backend 503 JSON error
    // returned through the proxy must be preserved instead of falling back to the 401 response.
    for (const listener of listeners) {
      listener({
        source: parentWin,
        origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
        data: {
          type: "fazer/bootstrap-state",
          state: {
            auth: { authenticated: false, userId: null, handle: null, email: null, checkedAt: 101 },
            appLock: { locked: false, lockedAt: null, updatedAt: 0 },
            networkMode: "mainnet",
            theme: { mode: "dark", palette: "cyan" },
            wallets: { mainnet: null, testnet: null },
            etag: null,
            revision: 2,
            updatedAt: 101,
          },
        },
      } as MessageEvent);
    }
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Sign in" } }), { status: 401 }));

    const execPromise = extensionFetch("/api/verify/intents/vi_123/execute", {
      method: "POST",
      headers: { "content-type": "application/json", "x-fazer-network-mode": "mainnet" },
      body: JSON.stringify({ method: "pin", pin: "123456" }),
    });
    await vi.waitFor(() => {
      const found = posted.find(
        (entry) =>
          typeof entry.data === "object" &&
          (entry.data as { type?: string; path?: string }).type === "fazer/api-proxy/request" &&
          (entry.data as { path?: string }).path === "/api/verify/intents/vi_123/execute",
      );
      expect(found).toBeDefined();
    });
    const execReq = posted.find(
      (entry) =>
        typeof entry.data === "object" &&
        (entry.data as { type?: string; path?: string }).type === "fazer/api-proxy/request" &&
        (entry.data as { path?: string }).path === "/api/verify/intents/vi_123/execute",
    )!.data as { requestId: string };

    for (const listener of listeners) {
      listener({
        source: parentWin,
        origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
        data: {
          type: "fazer/api-proxy/response",
          requestId: execReq.requestId,
          ok: false,
          status: 503,
          data: {
            error: {
              code: "SERVICE_UNAVAILABLE",
              message: "Mainnet payments are not configured yet. Switch to Testnet Mode in Settings to continue.",
            },
          },
          etag: null,
        },
      } as MessageEvent);
    }
    const execRes = await execPromise;
    expect(execRes.status).toBe(503);
    expect(await execRes.json()).toEqual({
      error: {
        code: "SERVICE_UNAVAILABLE",
        message: "Mainnet payments are not configured yet. Switch to Testnet Mode in Settings to continue.",
      },
    });
  });

  it("falls back to the proxy on a direct 401 for allowlisted reads and rejects unlisted paths", async () => {
    const posted: Array<{ data: unknown; origin: string }> = [];
    const listeners = new Set<(event: MessageEvent) => void>();
    const storage = new Map<string, string>();
    const parentWin = {
      postMessage: (data: unknown, origin: string) => {
        posted.push({ data, origin });
      },
    };
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: {
        parent: parentWin,
        location: { ancestorOrigins: ["chrome-extension://abcdefghijklmnopabcdefghijklmnop"] },
        localStorage: {
          getItem: (key: string) => storage.get(key) ?? null,
          setItem: (key: string, value: string) => storage.set(key, value),
        },
        addEventListener: (type: string, fn: (event: MessageEvent) => void) => {
          if (type === "message") listeners.add(fn);
        },
        removeEventListener: (type: string, fn: (event: MessageEvent) => void) => {
          if (type === "message") listeners.delete(fn);
        },
        dispatchEvent: () => true,
      },
    });

    initExtensionBridge();
    for (const listener of listeners) {
      listener({
        source: parentWin,
        origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
        data: {
          type: "fazer/bootstrap-state",
          state: {
            auth: { authenticated: true, userId: "user_1", handle: "zax", email: "zax@fazer.pro", checkedAt: 100 },
            appLock: { locked: false, lockedAt: null, updatedAt: 0 },
            networkMode: "mainnet",
            theme: { mode: "dark", palette: "cyan" },
            wallets: { mainnet: null, testnet: null },
            etag: null,
            revision: 1,
            updatedAt: 100,
          },
        },
      } as MessageEvent);
    }

    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Sign in" } }), { status: 401 }),
    );
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: fetchSpy });

    // The exact unread-count read is allowlisted: its 401 must retry through the worker proxy.
    const allowed = extensionFetch("/api/notifications?limit=1");
    const proxyReq = [...posted].reverse().find(
      (entry) =>
        typeof entry.data === "object" &&
        (entry.data as { type?: string }).type === "fazer/api-proxy/request",
    )!.data as { requestId: string; path: string };
    expect(proxyReq.path).toBe("/api/notifications?limit=1");
    for (const listener of listeners) {
      listener({
        source: parentWin,
        origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
        data: {
          type: "fazer/api-proxy/response",
          requestId: proxyReq.requestId,
          ok: true,
          status: 200,
          data: { unreadCount: 3 },
          etag: null,
        },
      } as MessageEvent);
    }
    const allowedRes = await allowed;
    expect(allowedRes.status).toBe(200);
    expect(await allowedRes.json()).toEqual({ unreadCount: 3 });

    // v0.2.8: the whole /api/notifications read is allowlisted, so a different query proxies too.
    const secondAllowed = extensionFetch("/api/notifications?limit=2&page=1");
    const secondReq = [...posted].reverse().find(
      (entry) =>
        typeof entry.data === "object" &&
        (entry.data as { type?: string }).type === "fazer/api-proxy/request" &&
        (entry.data as { path?: string }).path === "/api/notifications?limit=2&page=1",
    )!.data as { requestId: string; path: string };
    for (const listener of listeners) {
      listener({
        source: parentWin,
        origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
        data: {
          type: "fazer/api-proxy/response",
          requestId: secondReq.requestId,
          ok: true,
          status: 200,
          data: { unreadCount: 1 },
          etag: null,
        },
      } as MessageEvent);
    }
    const secondRes = await secondAllowed;
    expect(secondRes.status).toBe(200);

    // Off-allowlist paths still stay a plain fetch: the 401 is returned, nothing proxied.
    // These run last because a direct 401 on a protected read trips the auth latch by design.
    const deniedRes = await extensionFetch("/api/notifications/latest");
    expect(deniedRes.status).toBe(401);
    const vaultRes = await extensionFetch("/api/vaults/state");
    expect(vaultRes.status).toBe(401);
    const proxyPaths = posted
      .map((entry) => entry.data as { type?: string; path?: string })
      .filter((data) => data?.type === "fazer/api-proxy/request")
      .map((data) => data.path);
    expect(proxyPaths).toEqual(["/api/notifications?limit=1", "/api/notifications?limit=2&page=1"]);
  });

  it("does not re-emit a network-mode switch for bootstrap pushes carrying the already-active mode", async () => {
    const posted: Array<{ data: unknown; origin: string }> = [];
    const listeners = new Set<(event: MessageEvent) => void>();
    const storage = new Map<string, string>();
    const parentWin = {
      postMessage: (data: unknown, origin: string) => {
        posted.push({ data, origin });
      },
    };
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: {
        parent: parentWin,
        location: { ancestorOrigins: ["chrome-extension://abcdefghijklmnopabcdefghijklmnop"] },
        localStorage: {
          getItem: (key: string) => storage.get(key) ?? null,
          setItem: (key: string, value: string) => storage.set(key, value),
        },
        addEventListener: (type: string, fn: (event: MessageEvent) => void) => {
          if (type === "message") listeners.add(fn);
        },
        removeEventListener: (type: string, fn: (event: MessageEvent) => void) => {
          if (type === "message") listeners.delete(fn);
        },
        dispatchEvent: () => true,
      },
    });

    let modeEmissions = 0;
    const unsubscribe = subscribeNetworkMode(() => {
      modeEmissions += 1;
    });

    initExtensionBridge();
    const push = (networkMode: string, revision: number) => {
      for (const listener of listeners) {
        listener({
          source: parentWin,
          origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
          data: {
            type: "fazer/bootstrap-state",
            state: {
              auth: { authenticated: true, userId: "user_1", handle: "zax", email: "zax@fazer.pro", checkedAt: 100 },
              appLock: { locked: false, lockedAt: null, updatedAt: 0 },
              networkMode,
              theme: { mode: "dark", palette: "cyan" },
              wallets: { mainnet: null, testnet: null },
              etag: null,
              revision,
              updatedAt: 100 + revision,
            },
          },
        } as MessageEvent);
      }
    };

    // First push switches the frame to the worker's mode; repeat pushes of the same mode must not
    // re-notify subscribers (each notification was a full wallet reload plus SSE reconnect).
    const firstMode = readNetworkMode() === "mainnet" ? "testnet" : "mainnet";
    const otherMode = firstMode === "mainnet" ? "testnet" : "mainnet";
    push(firstMode, 1);
    expect(modeEmissions).toBe(1);
    expect(readNetworkMode()).toBe(firstMode);
    push(firstMode, 2);
    push(firstMode, 3);
    expect(modeEmissions).toBe(1);
    // A genuine mode change carried by a later push still switches exactly once.
    push(otherMode, 4);
    expect(modeEmissions).toBe(2);
    expect(readNetworkMode()).toBe(otherMode);
    push(otherMode, 5);
    expect(modeEmissions).toBe(2);
    unsubscribe();
  });

  it("ignores a stale bootstrap mode and reports user toggles as timestamped intents", async () => {
    const posted: Array<{ data: unknown; origin: string }> = [];
    const listeners = new Set<(event: MessageEvent) => void>();
    const storage = new Map<string, string>([["fazer:network_mode", "mainnet"]]);
    const parentWin = {
      postMessage: (data: unknown, origin: string) => {
        posted.push({ data, origin });
      },
    };
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: {
        parent: parentWin,
        location: { ancestorOrigins: ["chrome-extension://abcdefghijklmnopabcdefghijklmnop"] },
        localStorage: {
          getItem: (key: string) => storage.get(key) ?? null,
          setItem: (key: string, value: string) => storage.set(key, value),
        },
        addEventListener: (type: string, fn: (event: MessageEvent) => void) => {
          if (type === "message") listeners.add(fn);
        },
        removeEventListener: (type: string, fn: (event: MessageEvent) => void) => {
          if (type === "message") listeners.delete(fn);
        },
        dispatchEvent: () => true,
      },
    });

    const { writeNetworkMode } = await import("./network-mode-client");
    initExtensionBridge();
    const push = (networkMode: string, revision: number, networkModeUpdatedAt: number) => {
      for (const listener of listeners) {
        listener({
          source: parentWin,
          origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
          data: {
            type: "fazer/bootstrap-state",
            state: {
              auth: { authenticated: true, userId: "user_1", handle: "zax", email: "zax@fazer.pro", checkedAt: 100 },
              appLock: { locked: false, lockedAt: null, updatedAt: 0 },
              networkMode,
              networkModeUpdatedAt,
              theme: { mode: "dark", palette: "cyan" },
              wallets: { mainnet: null, testnet: null },
              etag: null,
              revision,
              updatedAt: 100 + revision,
            },
          },
        } as MessageEvent);
      }
    };

    // The user toggles testnet: an intent with the toggle's own timestamp reaches the parent.
    writeNetworkMode("testnet");
    const intents = posted
      .map((entry) => entry.data as { type?: string; mode?: string; at?: number })
      .filter((entry) => entry?.type === "fazer/network-mode-intent");
    expect(intents).toHaveLength(1);
    expect(intents[0]!.mode).toBe("testnet");
    expect(intents[0]!.at).toBeGreaterThan(0);
    const userIntentAt = intents[0]!.at!;

    // A stale worker push (older intent stamp) must not clobber the user's testnet toggle.
    push("mainnet", 2, userIntentAt - 1_000);
    expect(readNetworkMode()).toBe("testnet");

    // A newer worker intent still wins and is applied without echoing another intent back.
    posted.length = 0;
    push("mainnet", 3, userIntentAt + 1_000);
    expect(readNetworkMode()).toBe("mainnet");
    const echoes = posted
      .map((entry) => entry.data as { type?: string })
      .filter((entry) => entry?.type === "fazer/network-mode-intent");
    expect(echoes).toHaveLength(0);
  });
});

describe("extensionFetch cookie-blocked frame detection", () => {
  type PostedEntry = { data: unknown; origin: string };
  type Listeners = Set<(event: MessageEvent) => void>;

  afterEach(() => {
    resetExtensionBridgeForTests();
    vi.restoreAllMocks();
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "fetch");
  });

  const installSignedOutFrame = (revision = 1): { posted: PostedEntry[]; listeners: Listeners; parent: { postMessage: (d: unknown, o: string) => void } } => {
    const posted: PostedEntry[] = [];
    const listeners: Listeners = new Set();
    const storage = new Map<string, string>();
    const parentWin = {
      postMessage: (data: unknown, origin: string) => {
        posted.push({ data, origin });
      },
    };
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: {
        parent: parentWin,
        location: { ancestorOrigins: ["chrome-extension://abcdefghijklmnopabcdefghijklmnop"] },
        localStorage: {
          getItem: (key: string) => storage.get(key) ?? null,
          setItem: (key: string, value: string) => storage.set(key, value),
        },
        addEventListener: (type: string, fn: (event: MessageEvent) => void) => {
          if (type === "message") listeners.add(fn);
        },
        removeEventListener: (type: string, fn: (event: MessageEvent) => void) => {
          if (type === "message") listeners.delete(fn);
        },
        dispatchEvent: () => true,
      },
    });
    initExtensionBridge();
    for (const listener of listeners) {
      listener({
        source: parentWin,
        origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
        data: {
          type: "fazer/bootstrap-state",
          state: {
            auth: { authenticated: false, userId: null, handle: null, email: null, checkedAt: 100 },
            appLock: { locked: false, lockedAt: null, updatedAt: 0 },
            networkMode: "mainnet",
            theme: { mode: "dark", palette: "cyan" },
            wallets: { mainnet: null, testnet: null },
            etag: null,
            revision,
            updatedAt: 100,
          },
        },
      } as MessageEvent);
    }
    return { posted, listeners, parent: parentWin };
  };

  const stubUnauthorizedFetch = () => {
    const spy = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Sign in" } }), { status: 401 }),
    );
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: spy });
    return spy;
  };

  const answerProxyRequest = async (
    posted: PostedEntry[],
    listeners: Listeners,
    parent: { postMessage: (d: unknown, o: string) => void },
    path: string,
    { status = 200, data = null as unknown }: { status?: number; data?: unknown } = {},
  ): Promise<void> => {
    // The proxy request is only posted once the direct fetch has answered 401 - wait for it.
    await vi.waitFor(() => {
      const found = [...posted].reverse().find(
        (entry) =>
          typeof entry.data === "object" &&
          (entry.data as { type?: string; path?: string }).type === "fazer/api-proxy/request" &&
          (entry.data as { path?: string }).path === path,
      );
      expect(found).toBeDefined();
    });
    const req = [...posted].reverse().find(
      (entry) =>
        typeof entry.data === "object" &&
        (entry.data as { type?: string; path?: string }).type === "fazer/api-proxy/request" &&
        (entry.data as { path?: string }).path === path,
    )!.data as { requestId: string };
    for (const listener of listeners) {
      listener({
        source: parent,
        origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
        data: { type: "fazer/api-proxy/response", requestId: req.requestId, ok: status < 400, status, data, etag: null },
      } as MessageEvent);
    }
  };

  const proxyRequestCount = (posted: PostedEntry[]): number =>
    posted.filter(
      (entry) => typeof entry.data === "object" && (entry.data as { type?: string }).type === "fazer/api-proxy/request",
    ).length;

  it("after a direct 401 answered by the proxy, later allowlisted reads skip the certain-401 direct fetch", async () => {
    vi.useFakeTimers();
    const { posted, listeners, parent } = installSignedOutFrame();
    const fetchSpy = stubUnauthorizedFetch();

    // First read: direct 401, proxied 200 - the frame learns its cookies are blocked.
    const first = extensionFetch("/api/me");
    await answerProxyRequest(posted, listeners, parent, "/api/me", { status: 200, data: { user: { id: "u1" } } });
    const firstRes = await first;
    expect(firstRes.status).toBe(200);
    expect(await firstRes.json()).toEqual({ user: { id: "u1" } });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(proxyRequestCount(posted)).toBe(1);

    // Second read goes proxy-first: no direct request is sent at all. The burst-reuse window is
    // stepped past first so this read reaches the transport instead of joining the settled one.
    vi.advanceTimersByTime(2_500);
    fetchSpy.mockClear();
    const second = extensionFetch("/api/me");
    await answerProxyRequest(posted, listeners, parent, "/api/me", { status: 200, data: { user: { id: "u1" } } });
    const secondRes = await second;
    expect(secondRes.status).toBe(200);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(proxyRequestCount(posted)).toBe(2);

    // The wallet read benefits too: proxy-first, zero direct fetches.
    const wallet = extensionFetch("/api/wallet");
    await answerProxyRequest(posted, listeners, parent, "/api/wallet", { status: 200, data: { wallet: { address: "0xabc" } } });
    expect((await wallet).status).toBe(200);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Non-proxyable paths keep plain fetch even with the flag set.
    fetchSpy.mockResolvedValueOnce(new Response("{}", { status: 200 }));
    const settings = await extensionFetch("/api/settings");
    expect(settings.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(proxyRequestCount(posted)).toBe(3);
  });

  it("only a proxied 2xx marks the frame cookie-blocked; proxied 401/503 keep direct-first", async () => {
    // A proxied 401 (truly signed out) must not set the flag, but it is authoritative: the auth
    // latch trips and later protected reads short-circuit locally without any fetch.
    const first = installSignedOutFrame(1);
    let fetchSpy = stubUnauthorizedFetch();
    const refused = extensionFetch("/api/me");
    await answerProxyRequest(first.posted, first.listeners, first.parent, "/api/me", {
      status: 401,
      data: { error: { code: "UNAUTHORIZED", message: "Sign in" } },
    });
    expect((await refused).status).toBe(401);
    fetchSpy.mockClear();
    const stillDirect = extensionFetch("/api/me");
    await Promise.resolve();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(proxyRequestCount(first.posted)).toBe(1);
    expect((await stillDirect).status).toBe(401);

    // A proxied 503/504 (worker unreachable) must not set the flag either, but the undecidable 401
    // still fails closed: the latch trips so a dead-session frame stops hammering every reader
    // instead of looping 401s forever. The exempt session probe keeps re-verifying and releases
    // the latch the moment a real answer - direct or proxied - proves a sign-in.
    resetExtensionBridgeForTests();
    const second = installSignedOutFrame(2);
    fetchSpy = stubUnauthorizedFetch();
    const unreachable = extensionFetch("/api/me");
    await answerProxyRequest(second.posted, second.listeners, second.parent, "/api/me", { status: 503, data: null });
    expect((await unreachable).status).toBe(401);
    fetchSpy.mockClear();
    const again = extensionFetch("/api/me");
    await Promise.resolve();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((await again).status).toBe(401);
    expect(proxyRequestCount(second.posted)).toBe(1);
  });
});

describe("extensionFetch coalesced in-flight reads", () => {
  const jsonResponse = (data: unknown = { ok: true }) =>
    new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });

  const stubFetch = (impl?: () => Promise<Response>) => {
    const spy = vi.fn().mockImplementation(impl ?? (async () => jsonResponse()));
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: spy });
    return spy;
  };

  afterEach(() => {
    resetExtensionBridgeForTests();
    vi.useRealTimers();
    vi.restoreAllMocks();
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "fetch");
  });

  it("coalesces two concurrent /api/wallet GETs into one fetch and both callers read the body", async () => {
    const fetchSpy = stubFetch();
    const [a, b] = await Promise.all([extensionFetch("/api/wallet"), extensionFetch("/api/wallet")]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(await a.json()).toEqual({ ok: true });
    expect(await b.json()).toEqual({ ok: true });
  });

  it("partitions the shared read by the x-fazer-network-mode header", async () => {
    const fetchSpy = stubFetch();
    await Promise.all([
      extensionFetch("/api/wallet", { headers: { "x-fazer-network-mode": "mainnet" } }),
      extensionFetch("/api/wallet", { headers: { "x-fazer-network-mode": "testnet" } }),
    ]);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("never coalesces /api/wallet?force=1", async () => {
    const fetchSpy = stubFetch();
    await Promise.all([
      extensionFetch("/api/wallet?force=1"),
      extensionFetch("/api/wallet?force=1"),
      extensionFetch("/api/wallet"),
    ]);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it("coalesces concurrent /api/security/app-lock/status reads", async () => {
    const fetchSpy = stubFetch();
    await Promise.all([
      extensionFetch("/api/security/app-lock/status"),
      extensionFetch("/api/security/app-lock/status"),
    ]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("settled reads join inside the 2s burst window and refetch after it", async () => {
    vi.useFakeTimers();
    const fetchSpy = stubFetch();
    await extensionFetch("/api/wallet");
    // A cascading effect reading within the burst window joins the settled answer: one fetch total.
    vi.advanceTimersByTime(800);
    await extensionFetch("/api/wallet");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    // Past the window the next read is a real revalidation again.
    vi.advanceTimersByTime(2_500);
    await extensionFetch("/api/wallet");
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("a settled 5xx is never reused: the very next read retries the network", async () => {
    vi.useFakeTimers();
    const fetchSpy = stubFetch(async () => new Response("err", { status: 500 }));
    await extensionFetch("/api/wallet");
    vi.advanceTimersByTime(400);
    await extensionFetch("/api/wallet");
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("a POST during an in-flight read drops the shared read so the next GET fetches again", async () => {
    let releaseRead!: (res: Response) => void;
    const pendingRead = new Promise<Response>((resolve) => {
      releaseRead = resolve;
    });
    const fetchSpy = vi
      .fn()
      .mockImplementationOnce(() => pendingRead)
      .mockImplementation(async () => jsonResponse());
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: fetchSpy });

    const inFlight = extensionFetch("/api/security/app-lock/status");
    const post = extensionFetch("/api/security/app-lock/verify", { method: "POST", body: "{}" });
    const after = extensionFetch("/api/security/app-lock/status");
    releaseRead(jsonResponse({ locked: true }));
    await Promise.all([inFlight, post, after]);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it("an aborted caller rejects with AbortError while the shared read still resolves for others", async () => {
    let releaseRead!: (res: Response) => void;
    const pendingRead = new Promise<Response>((resolve) => {
      releaseRead = resolve;
    });
    const fetchSpy = vi.fn().mockImplementation(() => pendingRead);
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: fetchSpy });

    const controller = new AbortController();
    controller.abort();
    const other = extensionFetch("/api/me");
    const aborted = extensionFetch("/api/me", { signal: controller.signal });
    await expect(aborted).rejects.toMatchObject({ name: "AbortError" });
    releaseRead(jsonResponse({ user: { id: "u1" } }));
    const res = await other;
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ user: { id: "u1" } });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("a caller aborted mid-flight rejects while the shared read still resolves for others", async () => {
    let releaseRead!: (res: Response) => void;
    const pendingRead = new Promise<Response>((resolve) => {
      releaseRead = resolve;
    });
    const fetchSpy = vi.fn().mockImplementationOnce(() => pendingRead);
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: fetchSpy });

    const controller = new AbortController();
    const aborted = extensionFetch("/api/me", { signal: controller.signal });
    const other = extensionFetch("/api/me");
    controller.abort();
    await expect(aborted).rejects.toMatchObject({ name: "AbortError" });
    releaseRead(jsonResponse({ user: { id: "u1" } }));
    expect(await (await other).json()).toEqual({ user: { id: "u1" } });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("aborting the last caller kills the shared read so the next GET fetches fresh", async () => {
    const seen: { signal: AbortSignal | null } = { signal: null };
    const fetchSpy = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      seen.signal = init?.signal ?? null;
      return new Promise<Response>(() => {});
    });
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: fetchSpy });

    const controller = new AbortController();
    const hung = extensionFetch("/api/me", { signal: controller.signal });
    controller.abort();
    await expect(hung).rejects.toMatchObject({ name: "AbortError" });
    expect(seen.signal?.aborted).toBe(true);

    const next = extensionFetch("/api/me");
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    void next.catch(() => {});
  });

  it("a normal settle never aborts the shared request, so the response body stays readable", async () => {
    let sharedSignal: AbortSignal | null = null;
    const fetchSpy = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      sharedSignal = init?.signal ?? null;
      const res = new Response(JSON.stringify({ ok: true }), { status: 200 });
      // A real fetch body fails to read once its signal aborts; emulate that on the original response.
      const read = res.json.bind(res);
      res.json = async () => {
        if (sharedSignal?.aborted) throw new DOMException("aborted", "AbortError");
        return read();
      };
      return Promise.resolve(res);
    });
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: fetchSpy });

    const res = await extensionFetch("/api/me");
    expect(sharedSignal).not.toBeNull();
    expect((sharedSignal as unknown as AbortSignal).aborted).toBe(false);
    await expect(res.json()).resolves.toEqual({ ok: true });
  });

  it("a never-settling shared read stops capturing later callers after 20s", async () => {
    vi.useFakeTimers();
    const fetchSpy = vi.fn().mockImplementation(() => new Promise<Response>(() => {}));
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: fetchSpy });

    void extensionFetch("/api/notifications");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    void extensionFetch("/api/notifications");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(20_000);
    void extensionFetch("/api/notifications");
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("never coalesces a non-allowlisted path or non-GET methods", async () => {
    const fetchSpy = stubFetch();
    await Promise.all([extensionFetch("/api/settings"), extensionFetch("/api/settings")]);
    await Promise.all([
      extensionFetch("/api/me", { method: "HEAD" }),
      extensionFetch("/api/me", { method: "HEAD" }),
    ]);
    await extensionFetch("/api/me", { method: "POST", body: "{}" });
    expect(fetchSpy).toHaveBeenCalledTimes(5);
  });
});

describe("v0.2.8 synced proxy allowlist", () => {
  const ALLOWED_GET_EXACT = [
    "/api/me",
    "/api/wallet",
    "/api/security/app-lock/status",
    "/api/extension/sync",
    "/api/settings/network-mode",
    "/api/tokenized-stocks",
    "/api/send/quote",
    "/api/verify/intents",
    "/api/payments",
    "/api/chat/calls/active",
    "/api/claim/linked",
    "/api/accounts",
    "/api/notifications",
    "/api/refunds",
    "/api/asset-detail",
    "/api/asset-activity",
    "/api/send/escrow-allowlist",
    "/api/users/search",
  ];
  const ALLOWED_GET_PATTERNED = [
    "/api/resolve/x/alice",
    "/api/resolve/telegram/0xabc/extra",
    "/api/verify/intents/550e8400-e29b-41d4-a716-446655440000",
    "/api/payments/550e8400-e29b-41d4-a716-446655440000",
    "/api/users/fazeruser",
  ];
  const ALLOWED_POST_EXACT = [
    "/api/send/quote",
    "/api/security/app-lock/verify",
    "/api/security/app-lock/lock",
    "/api/security/app-lock/extend",
    "/api/pin/verify",
    "/api/auth/2fa/verify/passkey/options",
    "/api/verify/intents",
    "/api/claim/linked",
    "/api/notifications/read",
    "/api/refunds/claim",
    "/api/gas/preflight",
    "/api/wallet/refresh",
  ];
  const ALLOWED_POST_PATTERNED = [
    "/api/verify/intents/abc/execute",
    "/api/verify/intents/abc/passkey",
    "/api/verify/intents/abc/cancel",
    "/api/payments/abc/refund",
  ];

  it("matches the extension worker allowlist exactly (same matrix as sync-store.ts)", () => {
    for (const path of ALLOWED_GET_EXACT) {
      expect(isProxyableApiPath(path, "GET"), path).toBe(true);
    }
    for (const path of ALLOWED_GET_PATTERNED) {
      expect(isProxyableApiPath(path, "GET"), path).toBe(true);
    }
    // Queries are permitted on exact GET paths (the pathname alone is allowlisted).
    expect(isProxyableApiPath("/api/notifications?limit=1", "GET")).toBe(true);
    expect(isProxyableApiPath("/api/users/search?q=ali", "GET")).toBe(true);

    expect(isProxyableApiPath("/api/settings/network-mode", "PUT")).toBe(true);
    for (const path of ALLOWED_POST_EXACT) {
      expect(isProxyableApiPath(path, "POST"), path).toBe(true);
    }
    for (const path of ALLOWED_POST_PATTERNED) {
      expect(isProxyableApiPath(path, "POST"), path).toBe(true);
    }
    expect(isProxyableApiPath("/api/notifications", "DELETE")).toBe(true);

    // Everything unlisted - vaults, swaps, mutations, wrong methods, traversal - stays denied.
    const denied: Array<[string, string]> = [
      ["GET", "/api/vaults/state"],
      ["GET", "/api/vaults/markets"],
      ["POST", "/api/vaults/action"],
      ["GET", "/api/swap/quote"],
      ["POST", "/api/swap/execute"],
      ["POST", "/api/pin/set"],
      ["POST", "/api/auth/logout"],
      ["GET", "/api/notifications/latest"],
      ["GET", "/api/me-admin"],
      ["GET", "/api/tokenized-stocks/"],
      ["GET", "/api/wallet/export"],
      ["GET", "/api/wallet/../admin"],
      ["GET", "/api/resolve/"],
      ["GET", "/api/verify/intents/"],
      ["GET", "/api/payments/"],
      ["GET", "/api/%2e%2e/admin"],
      ["GET", "/api/wallet/%2fexport"],
      ["GET", "/api/wallet/%5cexport"],
      ["GET", "/api/wallet\export"],
      ["GET", "https://evil.example/api/me"],
      ["GET", "//evil.example/api/me"],
      ["POST", "/api/verify/intents/abc/refund"],
      ["POST", "/api/payments/abc"],
      ["POST", "/api/tokenized-stocks"],
      ["HEAD", "/api/tokenized-stocks"],
      ["DELETE", "/api/me"],
      ["DELETE", "/api/notifications/read"],
      ["PUT", "/api/me"],
      ["PATCH", "/api/me"],
    ];
    for (const [method, path] of denied) {
      expect(isProxyableApiPath(path, method), `${method} ${path}`).toBe(false);
    }
  });

  it("rewrites a v0.2.7 'Disallowed proxy route' 403 into an upgrade notice without tripping auth", async () => {
    const posted: Array<{ data: unknown; origin: string }> = [];
    const listeners = new Set<(event: MessageEvent) => void>();
    const storage = new Map<string, string>();
    const parentWin = {
      postMessage: (data: unknown, origin: string) => {
        posted.push({ data, origin });
      },
    };
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: {
        parent: parentWin,
        location: { ancestorOrigins: ["chrome-extension://abcdefghijklmnopabcdefghijklmnop"] },
        localStorage: {
          getItem: (key: string) => storage.get(key) ?? null,
          setItem: (key: string, value: string) => storage.set(key, value),
        },
        addEventListener: (type: string, fn: (event: MessageEvent) => void) => {
          if (type === "message") listeners.add(fn);
        },
        removeEventListener: (type: string, fn: (event: MessageEvent) => void) => {
          if (type === "message") listeners.delete(fn);
        },
        dispatchEvent: () => true,
      },
    });

    initExtensionBridge();
    for (const listener of listeners) {
      listener({
        source: parentWin,
        origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
        data: {
          type: "fazer/bootstrap-state",
          state: {
            auth: { authenticated: true, userId: "user_1", handle: "zax", email: "zax@fazer.pro", checkedAt: 100 },
            appLock: { locked: false, lockedAt: null, updatedAt: 0 },
            networkMode: "mainnet",
            theme: { mode: "dark", palette: "cyan" },
            wallets: { mainnet: null, testnet: null },
            etag: null,
            revision: 1,
            updatedAt: 100,
          },
        },
      } as MessageEvent);
    }

    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Sign in" } }), { status: 401 }),
    );
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: fetchSpy });

    const pending = extensionFetch("/api/notifications");
    const proxyReq = [...posted].reverse().find(
      (entry) =>
        typeof entry.data === "object" &&
        (entry.data as { type?: string }).type === "fazer/api-proxy/request",
    )!.data as { requestId: string; path: string };
    for (const listener of listeners) {
      listener({
        source: parentWin,
        origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
        data: {
          type: "fazer/api-proxy/response",
          requestId: proxyReq.requestId,
          ok: false,
          status: 403,
          data: { error: { code: "FORBIDDEN", message: "Disallowed proxy route" } },
          etag: null,
        },
      } as MessageEvent);
    }
    const res = await pending;
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: {
        code: "FORBIDDEN",
        message: "Update the Fazer extension to v0.2.8 to use this feature.",
      },
    });
    expect(isAuthLatched()).toBe(false);
  });
});
