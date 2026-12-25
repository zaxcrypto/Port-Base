import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  asOrbNotifyState,
  bindOrbNotificationDom,
  computeOrbNotifyPillWidth,
  computeOrbPortalPlacement,
  computeOrbStackPlacement,
  createBackgroundNotificationWatcher,
  createOrbNotificationPillDom,
  createOrbPillController,
  createOrbToastStackController,
  createSyntheticOrbNotificationItem,
  DEFAULT_ORB_NOTIFY_STATE,
  describeOrbPillPresentation,
  orbTokenIconDataUri,
  FAZER_ORB_AVATAR_PRESETS,
  findActiveOrbTabIds,
  formatCompactUsdcAmount,
  formatOrbEventSummary,
  formatOrbSummary,
  formatShortChainName,
  isIncomingCallNotification,
  isMountableOrbTab,
  isOrbNotifyMessage,
  isOrbNotificationLiveFresh,
  isTestOrbNotifyTrigger,
  NOTIFY_PILL_STYLE,
  ORB_ACTIVE_INTERVAL_MS,
  ORB_AUTH_BACKOFF_MS,
  ORB_CALL_MAX_DURATION_MS,
  ORB_CALL_RING_MS,
  ORB_DEBUG_TEST_MESSAGE,
  ORB_FOCUS_BURST_DELAYS_MS,
  ORB_FOCUS_THROTTLE_MS,
  ORB_IDLE_MIN_INTERVAL_MS,
  ORB_NOTIFY_DEBUG_KEY,
  ORB_NOTIFY_MESSAGE,
  ORB_PILL_AUTO_CLOSE_MS,
  ORB_PILL_GAP_MS,
  ORB_POLL_INTERVAL_MINUTES,
  ORB_POLL_NOW_MESSAGE,
  ORB_TEST_NOTIFY_MESSAGE,
  ORB_TOAST_AUTO_DISMISS_MS,
  ORB_TOAST_MAX_VISIBLE,
  orbVoiceBarHeight,
  resolveOrbAvatarPreset,
  resolveOrbNotificationRoute,
  shouldDisplayOrbNotification,
  type OrbNotificationItem,
  type OrbNotifyDebugState,
  type OrbNotifyMessage,
  type OrbNotifyStorageState,
  type OrbQueryTab,
  type OrbTabQueryInfo,
  type OrbToastStackView,
} from "./orb-notifications.ts";
import {
  asCallIslandState,
  asCallRehydrationIslandState,
  CALL_ACTION_MESSAGE,
  CALL_STATE_MESSAGE,
  callIslandStatusText,
  formatCallIslandTimer,
  isCallActionMessage,
  isCallStateMessage,
  type CallIslandState,
} from "./call-sync.ts";
import { createOrbCallPillController } from "./orb-notifications.ts";

function sampleItem(id: string, summary = `Received 10 USDC from @alice (${id})`): OrbNotificationItem {
  return {
    id,
    type: "payment",
    category: "payment",
    title: "USDC Received",
    body: summary,
    summary,
    createdAt: "2026-11-28T10:00:00.000Z",
    url: "/activity",
  };
}

test("background watcher polls while active or idle (skips only when locked) and backs off in-memory on 401 for 30s", async () => {
  let idleState: "active" | "idle" | "locked" = "active";
  let state: OrbNotifyStorageState = {
    ...DEFAULT_ORB_NOTIFY_STATE,
    authBackoffUntil: 999_999_999,
  };
  let debug = null as OrbNotifyDebugState | null;
  let fetchCount = 0;
  let status = 200;
  let clock = 10_000;
  const credentialsSeen: (RequestCredentials | undefined)[] = [];

  const watcher = createBackgroundNotificationWatcher({
    webOrigin: "https://fazer.pro",
    getIdleState: async () => idleState,
    getState: async () => state,
    setState: async (next) => {
      state = next;
    },
    setDebugState: async (nextDebug) => {
      debug = nextDebug;
    },
    fetchFn: (async (_url: string | URL, init?: RequestInit) => {
      fetchCount += 1;
      credentialsSeen.push(init?.credentials);
      return new Response(JSON.stringify({ items: [], cursor: "c1" }), { status });
    }) as typeof fetch,
    getActiveTabId: async () => 7,
    sendToTab: async () => { },
    now: () => clock,
  });

  // Screen locked: zero requests.
  idleState = "locked";
  assert.deepEqual(await watcher.poll(), { polled: false, delivered: 0, reason: "inactive" });
  assert.equal(fetchCount, 0);
  assert.equal(debug?.lastReason, "inactive");

  // Idle (unlocked dimmed orb): MUST still poll so notifications wake the orb. Also ignores stale storage authBackoffUntil.
  idleState = "idle";
  status = 401;
  const unauth = await watcher.poll();
  assert.equal(unauth.reason, "unauthorized");
  assert.equal(fetchCount, 1);
  assert.equal(credentialsSeen[0], "include");
  assert.equal(state.authBackoffUntil, 0);
  assert.equal(debug?.lastStatus, 401);
  assert.equal(debug?.lastReason, "unauthorized");

  // Respects in-memory 30s 401 backoff without hitting server again.
  const backedOff = await watcher.poll();
  assert.deepEqual(backedOff, { polled: false, delivered: 0, reason: "auth_backoff" });
  assert.equal(fetchCount, 1);

  // After 30s backoff expires automatically, polling resumes without waiting 5 minutes.
  clock += ORB_AUTH_BACKOFF_MS;
  status = 200;
  const resumed = await watcher.poll();
  assert.equal(resumed.polled, true);
  assert.equal(fetchCount, 2);
  assert.equal(debug?.lastStatus, 200);

  // Explicit resetBackoff clears in-memory backoff immediately too.
  status = 403;
  await watcher.poll();
  assert.equal((await watcher.poll()).reason, "auth_backoff");
  status = 200;
  await watcher.resetBackoff();
  const ok = await watcher.poll();
  assert.equal(ok.polled, true);
  assert.equal(fetchCount, 4);
  assert.equal(state.authBackoffUntil, 0);
});

test("background watcher resets cursor and etag on 400 so a bad cursor can never loop forever", async () => {
  let state: OrbNotifyStorageState = {
    ...DEFAULT_ORB_NOTIFY_STATE,
    cursor: "stale-cursor",
    etag: 'W/"stale"',
  };
  let status = 400;
  let fetchCount = 0;
  const seenUrls: string[] = [];

  const watcher = createBackgroundNotificationWatcher({
    webOrigin: "https://fazer.pro",
    getIdleState: async () => "active",
    getState: async () => state,
    setState: async (next) => {
      state = next;
    },
    setDebugState: async () => {},
    fetchFn: (async (url: string | URL) => {
      fetchCount += 1;
      seenUrls.push(String(url));
      return new Response(JSON.stringify({ items: [], cursor: "fresh-cursor" }), { status });
    }) as typeof fetch,
    getActiveTabId: async () => 7,
    sendToTab: async () => {},
    now: () => 10_000,
  });

  const first = await watcher.poll();
  assert.equal(first.reason, "cursor_reset");
  assert.equal(first.status, 400);
  assert.equal(state.cursor, null);
  assert.equal(state.etag, null);
  assert.ok(seenUrls[0].includes("since=stale-cursor"), "first poll still sends the stored cursor");

  // The very next poll reseeds cleanly instead of erroring again: no since, no etag params.
  status = 200;
  const second = await watcher.poll();
  assert.equal(second.polled, true);
  assert.equal(second.reason === "cursor_reset", false);
  assert.equal(fetchCount, 2);
  assert.ok(!seenUrls[1].includes("since="), "reseed poll drops the dead cursor");
  assert.ok(!seenUrls[1].includes("etag="), "reseed poll drops the dead etag");
});

test("background watcher persists cursor, deduplicates seen IDs, uses ?etag= for 304, and broadcasts only to active tab", async () => {
  let state: OrbNotifyStorageState = {
    cursor: "cur-0",
    etag: 'W/"cur-0:1"',
    seenIds: ["seen-old"],
    lastPollAt: 100,
    authBackoffUntil: 0,
  };
  const calls: { url: string; hasHeaders: boolean }[] = [];
  const broadcasts: { tabId: number; msg: OrbNotifyMessage }[] = [];
  let mode: "200" | "304" = "200";

  const itemDup = sampleItem("seen-old", "Duplicate");
  const itemNew = sampleItem("notif-2", "New message from @dev");

  const watcher = createBackgroundNotificationWatcher({
    webOrigin: "https://fazer.pro",
    getIdleState: async () => "active",
    getState: async () => state,
    setState: async (next) => {
      state = next;
    },
    fetchFn: (async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), hasHeaders: Boolean(init?.headers) });
      if (mode === "304") {
        return new Response(null, { status: 304 });
      }
      return new Response(
        JSON.stringify({
          items: [itemDup, itemNew],
          cursor: "cur-2",
        }),
        { status: 200, headers: { ETag: 'W/"cur-2:2"' } },
      );
    }) as typeof fetch,
    getActiveTabId: async () => 42,
    sendToTab: async (tabId, msg) => {
      broadcasts.push({ tabId, msg });
    },
    now: () => 5000,
  });

  const first = await watcher.poll();
  assert.deepEqual(first, { polled: true, delivered: 1, status: 200 });
  assert.equal(
    calls[0].url,
    "https://fazer.pro/api/notifications/latest?since=cur-0&etag=W%2F%22cur-0%3A1%22",
  );
  assert.equal(calls[0].hasHeaders, false);
  assert.equal(state.cursor, "cur-2");
  assert.equal(state.etag, 'W/"cur-2:2"');
  assert.deepEqual(state.seenIds, ["seen-old", "notif-2:2026-11-28T10:00:00.000Z"]);
  assert.equal(broadcasts.length, 1);
  assert.equal(broadcasts[0].tabId, 42);
  assert.equal(broadcasts[0].msg.type, ORB_NOTIFY_MESSAGE);
  assert.deepEqual(broadcasts[0].msg.items.map((i) => i.id), ["notif-2"]);

  // A coalesced notification keeping the same id but refreshing createdAt is a new occurrence.
  const coalesced = { ...itemNew, createdAt: "2026-11-28T10:05:00.000Z", summary: "2 new messages from @dev" };
  let coalescedSent = false;
  const coalescedWatcher = createBackgroundNotificationWatcher({
    webOrigin: "https://fazer.pro",
    getIdleState: async () => "idle",
    getState: async () => state,
    setState: async (next) => {
      state = next;
    },
    fetchFn: (async () => {
      if (coalescedSent) return new Response(null, { status: 304 });
      coalescedSent = true;
      return new Response(JSON.stringify({ items: [coalesced], cursor: "cur-3" }), {
        status: 200,
        headers: { ETag: 'W/"cur-3:3"' },
      });
    }) as typeof fetch,
    getActiveTabId: async () => 42,
    sendToTab: async (tabId, msg) => {
      broadcasts.push({ tabId, msg });
    },
    now: () => 6000,
  });
  const third = await coalescedWatcher.poll();
  assert.equal(third.delivered, 1);
  assert.equal(broadcasts[1].msg.items[0].summary, "2 new messages from @dev");

  // 304 Not Modified emits zero broadcasts and zero redundant state writes.
  mode = "304";
  const second = await watcher.poll();
  assert.deepEqual(second, { polled: true, delivered: 0, reason: "not_modified", status: 304 });
  assert.equal(
    calls[1].url,
    "https://fazer.pro/api/notifications/latest?since=cur-3&etag=W%2F%22cur-3%3A3%22",
  );
  assert.equal(broadcasts.length, 2);
});

test("createOrbPillController auto-closes after 5000ms, pauses on hover, closes cleanly on mouseleave/click, and queues FIFO", () => {
  let clock = 1000;
  let seq = 0;
  const timers = new Map<number, { fn: () => void; ms: number }>();
  const shown: string[] = [];
  let hiddenCount = 0;
  let panelOpen = false;

  const ctrl = createOrbPillController({
    isPanelOpen: () => panelOpen,
    onShow: (summary) => shown.push(summary),
    onHide: () => {
      hiddenCount += 1;
    },
    setTimeoutFn: (fn, ms) => {
      const id = ++seq;
      timers.set(id, { fn, ms });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeoutFn: (t) => {
      if (t !== undefined) timers.delete(t as unknown as number);
    },
    now: () => clock,
  });

  const fireNextTimer = () => {
    const first = [...timers.entries()][0];
    assert.ok(first, "expected an active timer");
    timers.delete(first[0]);
    clock += first[1].ms;
    first[1].fn();
  };

  assert.equal(ORB_PILL_AUTO_CLOSE_MS, 5000);

  // Rapid back-to-back enqueue shows first immediately and queues second without overlap.
  ctrl.enqueue([
    sampleItem("n1", "Received 10 USDC from @jerallaire"),
    sampleItem("n2", "Refund received: 25 USDC"),
  ]);
  assert.deepEqual(shown, ["Received 10 USDC from @jerallaire"]);
  assert.equal(ctrl.isShowing(), true);
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].ms, 5000);

  // Hover after 2s pauses timer cleanly.
  clock += 2000;
  ctrl.setHovered(true);
  assert.equal(timers.size, 0);
  assert.equal(ctrl.isShowing(), true);

  // Mouseleave resumes remaining 3000ms countdown and closes cleanly on expiration.
  ctrl.setHovered(false);
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].ms, 3000);
  fireNextTimer();
  assert.equal(hiddenCount, 1);
  assert.equal(ctrl.isShowing(), false);

  // Gap timer transitions cleanly to the queued second notification.
  assert.equal(timers.size, 1);
  fireNextTimer();
  assert.deepEqual(shown, ["Received 10 USDC from @jerallaire", "Refund received: 25 USDC"]);
  assert.equal(ctrl.isShowing(), true);

  // Clicking orb / opening panel dismisses active pill immediately.
  panelOpen = true;
  ctrl.onPanelOpen();
  assert.equal(hiddenCount, 2);
  assert.equal(ctrl.isShowing(), false);
  assert.equal(timers.size, 0);
});

test("formatOrbSummary sanitizes dashes/emojis and background + content wiring matches zero-spike rules", () => {
  assert.equal(
    formatOrbSummary(sampleItem("e1", "Received 5 USDC 🎉 — check now")),
    "Received 5 USDC - check now",
  );
  assert.deepEqual(asOrbNotifyState(null), DEFAULT_ORB_NOTIFY_STATE);
  assert.equal(isOrbNotifyMessage({ type: ORB_NOTIFY_MESSAGE, items: [sampleItem("1")] }), true);
  assert.equal(isOrbNotifyMessage({ type: ORB_NOTIFY_MESSAGE, items: [] }), false);

  const manifest = JSON.parse(readFileSync(new URL("../public/manifest.json", import.meta.url), "utf8"));
  assert.ok(!manifest.permissions.includes("alarms"), "open-only sync needs no alarms permission");
  assert.ok(manifest.permissions.includes("idle"));

  const content = readFileSync(new URL("./content.ts", import.meta.url), "utf8");
  assert.ok(content.includes("button[data-notify], button[data-idle][data-notify] { opacity: 1 !important; }"));
  assert.ok(content.includes("overflow: visible;"));
  assert.ok(content.includes("notifyHost.dataset.dotsPay = \"notify\""));
  assert.ok(content.includes("mountTarget: document.documentElement"));
  assert.ok(content.includes("button[data-attention] .orb {"));
  assert.ok(content.includes("button[data-attention] .eye {"));
  assert.ok(content.includes("translateY(-8px)"));
  assert.ok(content.includes("translateY(-4px)"));
  assert.ok(content.includes("scaleY(0.12)"));
  assert.ok(content.includes("transform-origin: center"));
  assert.ok(content.includes("pendingNotifyItems"));
  assert.ok(content.includes("isTestOrbNotifyTrigger"));
  assert.ok(!content.includes("/api/notifications/latest"), "content script must never poll backend directly");

  const background = readFileSync(new URL("./background.ts", import.meta.url), "utf8");
  assert.ok(background.includes("findActiveOrbTabIds"));
  assert.ok(background.includes("chrome.tabs?.onActivated"));
  assert.ok(background.includes("chrome.windows?.onFocusChanged"));
  assert.ok(background.includes("ORB_NOTIFY_DEBUG_KEY"));
  assert.ok(background.includes("isTestOrbNotifyTrigger"));
  assert.ok(background.includes("ORB_POLL_NOW_MESSAGE"));
  assert.equal(ORB_NOTIFY_DEBUG_KEY, "fazer_orb_notify_debug");
  assert.equal(ORB_DEBUG_TEST_MESSAGE, "fazer/debug-test-orb-notify");
  assert.equal(ORB_TEST_NOTIFY_MESSAGE, "fazer/test-orb-notify");
  assert.equal(ORB_POLL_NOW_MESSAGE, "fazer/poll-notifications");

  // Also assert build output manifest configures fazer-sync.js with all_frames: true for iframe SSE delivery.
  const buildScript = readFileSync(new URL("../build.mjs", import.meta.url), "utf8");
  assert.ok(buildScript.includes('js: ["fazer-sync.js"], run_at: "document_idle", all_frames: true'));

  const distManifest = JSON.parse(readFileSync(new URL("../dist/manifest.json", import.meta.url), "utf8"));
  const syncEntry = distManifest.content_scripts.find((e: { js?: string[] }) => e.js?.includes("fazer-sync.js"));
  assert.equal(syncEntry?.all_frames, true);
});

test("createBackgroundNotificationWatcher requires sendToTab ack before burning seenIds/cursor and allows force: true unthrottled polls", async () => {
  let state: OrbNotifyStorageState = {
    cursor: "cur-0",
    etag: 'W/"cur-0:0"',
    seenIds: [],
    lastPollAt: 100,
    authBackoffUntil: 0,
  };
  let clock = 50_000;
  let deliverAck = false;
  let fetchCount = 0;
  const item = sampleItem("ack-1", "Received 10.00 USDC");
  let currentItem = item;
  const deliveredMessages: OrbNotifyMessage[] = [];

  const watcher = createBackgroundNotificationWatcher({
    webOrigin: "https://fazer.pro",
    getIdleState: async () => "idle",
    getState: async () => state,
    setState: async (next) => {
      state = next;
    },
    fetchFn: (async () => {
      fetchCount += 1;
      return new Response(JSON.stringify({ items: [currentItem], cursor: "cur-1" }), {
        status: 200,
        headers: { ETag: 'W/"cur-1:1"' },
      });
    }) as typeof fetch,
    getActiveTabId: async () => 55,
    sendToTab: async (_tabId, message) => {
      deliveredMessages.push(message);
      return deliverAck;
    },
    now: () => clock,
  });

  // Poll #1 while unacknowledged (e.g. sheetOpen or tab lacked content script): does NOT burn cursor or seenIds.
  const unacked = await watcher.poll();
  assert.deepEqual(unacked, { polled: true, delivered: 0, status: 200 });
  assert.equal(state.cursor, "cur-0");
  assert.deepEqual(state.seenIds, []);

  // Poll #2 within ORB_FOCUS_THROTTLE_MS with force: true bypasses throttle and commits once displayed === true.
  // A same-id row reissued while pending supersedes the older undelivered snapshot instead of doubling it.
  clock += 1_000;
  currentItem = { ...item, createdAt: "2026-11-28T10:01:00.000Z", summary: "2 new messages from @dev" };
  deliverAck = true;
  const forced = await watcher.poll({ throttled: true, force: true });
  assert.deepEqual(forced, { polled: true, delivered: 1, status: 200 });
  assert.equal(fetchCount, 2);
  assert.equal(state.cursor, "cur-1");
  assert.equal(state.seenIds.length, 1);
  assert.equal(deliveredMessages.at(-1)?.items.length, 1);
  assert.equal(deliveredMessages.at(-1)?.items[0]?.summary, "2 new messages from @dev");
});

test("createBackgroundNotificationWatcher never triggers WorkerGlobalScope Illegal invocation on strict this-checked fetch", async () => {
  let state: OrbNotifyStorageState = { ...DEFAULT_ORB_NOTIFY_STATE };
  let observedReceiver: unknown = Symbol("unset");
  let observedInit: RequestInit | undefined;
  let debugReason: string | null = null;

  function strictWorkerFetch(this: unknown, _input: string | URL | Request, init?: RequestInit): Promise<Response> {
    if (this !== globalThis && this !== undefined) {
      throw new TypeError("Failed to execute 'fetch' on 'WorkerGlobalScope': Illegal invocation");
    }
    observedReceiver = this;
    observedInit = init;
    return Promise.resolve(new Response(JSON.stringify({ items: [], cursor: "c-strict" }), { status: 200 }));
  }

  const watcher = createBackgroundNotificationWatcher({
    webOrigin: "https://fazer.pro",
    getIdleState: async () => "active",
    getState: async () => state,
    setState: async (next) => {
      state = next;
    },
    setDebugState: (debug) => {
      debugReason = debug.lastReason;
    },
    fetchFn: strictWorkerFetch as typeof fetch,
    getActiveTabId: async () => 12,
    sendToTab: async () => true,
    now: () => 25_000,
  });

  const outcome = await watcher.poll();
  assert.deepEqual(outcome, { polled: true, delivered: 0, status: 200 });
  assert.equal(observedReceiver, globalThis);
  assert.equal(observedInit?.credentials, "include");
  assert.equal(observedInit?.cache, "no-store");
  assert.equal(debugReason, "ok");

  const bgSource = readFileSync(new URL("./background.ts", import.meta.url), "utf8");
  assert.ok(bgSource.includes("globalThis.fetch.call(globalThis, input, init)"));
});

test("isMountableOrbTab allows third-party tabs without broad tabs permission and rejects WEB_ORIGIN/chrome pages", () => {
  // Chrome omits tab.url on third-party tabs (e.g. x.com) without "tabs" permission.
  assert.equal(isMountableOrbTab({ id: 12 }, "https://fazer.pro"), true);
  assert.equal(isMountableOrbTab({ id: 12, url: undefined }, "https://fazer.pro"), true);
  assert.equal(isMountableOrbTab({ id: 12, url: "https://x.com/home" }, "https://fazer.pro"), true);
  assert.equal(isMountableOrbTab({ id: 12, url: "https://fazer.pro/wallet" }, "https://fazer.pro"), false);
  assert.equal(isMountableOrbTab({ id: 12, url: "chrome://extensions" }, "https://fazer.pro"), false);
  assert.equal(isMountableOrbTab({ url: "https://x.com" }, "https://fazer.pro"), false);
});

test("throttled focus/tab polls skip requests within ORB_FOCUS_THROTTLE_MS", async () => {
  let clock = 50_000;
  let fetchCount = 0;
  let state: OrbNotifyStorageState = { ...DEFAULT_ORB_NOTIFY_STATE };

  const watcher = createBackgroundNotificationWatcher({
    webOrigin: "https://fazer.pro",
    getIdleState: async () => "active",
    getState: async () => state,
    setState: async (next) => {
      state = next;
    },
    fetchFn: (async () => {
      fetchCount += 1;
      return new Response(JSON.stringify({ items: [], cursor: "c1" }), { status: 200 });
    }) as typeof fetch,
    getActiveTabId: async () => 12,
    sendToTab: async () => { },
    now: () => clock,
  });

  await watcher.poll({ throttled: true });
  assert.equal(fetchCount, 1);

  clock += ORB_FOCUS_THROTTLE_MS - 1_000;
  const skipped = await watcher.poll({ throttled: true });
  assert.deepEqual(skipped, { polled: false, delivered: 0, reason: "throttled" });
  assert.equal(fetchCount, 1);

  clock += 2_000;
  await watcher.poll({ throttled: true });
  assert.equal(fetchCount, 2);
});

function makeFakeElement(rect = { left: 1200, top: 680, right: 1255, bottom: 735, width: 55, height: 55 }) {
  const vars = new Map<string, string>();
  const priorities = new Map<string, string>();
  const styleProps: Record<string, string> = {};
  const animations: { keyframes: unknown; options: unknown; cancelled: boolean }[] = [];
  const children: unknown[] = [];
  const dataset: Record<string, string | undefined> = {};
  const el = {
    dataset,
    hidden: false,
    textContent: "",
    scrollWidth: 0,
    offsetWidth: 0,
    isConnected: true,
    parentNode: null as unknown,
    children,
    animations,
    getBoundingClientRect: () => rect,
    append(child: { parentNode?: unknown }) {
      child.parentNode = el;
      children.push(child);
    },
    style: new Proxy(styleProps, {
      set(target, prop: string, val: string) {
        target[prop] = val;
        return true;
      },
      get(target, prop: string) {
        if (prop === "setProperty") {
          return (k: string, v: string, priority?: string) => {
            vars.set(k, v);
            target[k] = v;
            priorities.set(k, priority ?? "");
          };
        }
        if (prop === "getPropertyValue") {
          return (k: string) => vars.get(k) ?? target[k] ?? "";
        }
        if (prop === "getPropertyPriority") {
          return (k: string) => priorities.get(k) ?? "";
        }
        if (prop === "removeProperty") {
          return (k: string) => {
            const prev = vars.get(k) ?? target[k] ?? "";
            vars.delete(k);
            priorities.delete(k);
            delete target[k];
            return prev;
          };
        }
        return target[prop] ?? "";
      },
    }) as unknown as CSSStyleDeclaration,
    animate(keyframes: unknown, options: unknown) {
      const anim = { keyframes, options, cancelled: false, cancel() { anim.cancelled = true; } };
      animations.push(anim);
      return anim as unknown as Animation;
    },
  };
  return el;
}

test("findActiveOrbTabIds queries windowType: normal so extension popups like MetaMask never hijack delivery", async () => {
  const queries: OrbTabQueryInfo[] = [];
  const tabsByMode = new Map<string, OrbQueryTab[]>([
    // Simulate MetaMask popup being focused so lastFocusedWindow+normal may return empty, falling back to normal window tab.
    ["last", []],
    ["current", [{ id: 101, url: "https://fazer.pro/wallet" }]],
    ["all", [{ id: 202 }, { id: 101, url: "https://fazer.pro/wallet" }]],
  ]);

  const ids = await findActiveOrbTabIds(async (q) => {
    queries.push(q);
    if (q.lastFocusedWindow) return tabsByMode.get("last")!;
    if (q.currentWindow) return tabsByMode.get("current")!;
    return tabsByMode.get("all")!;
  }, "https://fazer.pro");

  assert.equal(queries.length, 3);
  assert.ok(queries.every((q) => q.windowType === "normal"));
  assert.deepEqual(ids, [202]);
});

test("isTestOrbNotifyTrigger and createSyntheticOrbNotificationItem sanitize test notifications", () => {
  assert.equal(isTestOrbNotifyTrigger({ type: "fazer/test-orb-notify" }), true);
  assert.equal(isTestOrbNotifyTrigger({ type: "fazer/debug-test-orb-notify", summary: "Hello" }), true);
  assert.equal(isTestOrbNotifyTrigger({ type: "other" }), false);

  const item = createSyntheticOrbNotificationItem("Received 10.00 USDC — Arc 🎉", "https://fazer.pro", 1_700_000_000_000);
  assert.equal(item.summary, "Received 10.00 USDC - Arc");
  assert.equal(item.url, "https://fazer.pro/notifications");
});

test("computeOrbPortalPlacement anchors fixed coordinates beside left or right orb", () => {
  const rightSide = computeOrbPortalPlacement({ left: 1200, top: 680, right: 1255, bottom: 735, width: 55, height: 55 }, 1280, 800);
  assert.equal(rightSide.side, "right");
  assert.equal(rightSide.right, "90px");
  assert.equal(rightSide.left, "auto");
  assert.equal(rightSide.height, 47);

  const leftSide = computeOrbPortalPlacement({ left: 20, top: 300, right: 75, bottom: 355, width: 55, height: 55 }, 1280, 800);
  assert.equal(leftSide.side, "left");
  assert.equal(leftSide.left, "85px");
  assert.equal(leftSide.right, "auto");
});

test("computeOrbStackPlacement flips horizontal anchor by orb side and grows the column inward", () => {
  // Orb parked bottom right: pills anchor left of the orb, first row centered on it, column grows up.
  const bottomRight = computeOrbStackPlacement({ left: 1206, top: 726, right: 1260, bottom: 780, width: 54, height: 54 }, 1280, 800, 44);
  assert.equal(bottomRight.side, "right");
  assert.equal(bottomRight.vdir, "up");
  assert.equal(bottomRight.right, "84px");
  assert.equal(bottomRight.left, "auto");
  assert.equal(bottomRight.top, "auto");
  assert.equal(bottomRight.bottom, "25px");

  // Orb dropped on the left half near the top: pills anchor right of the orb and stack downward.
  const topLeft = computeOrbStackPlacement({ left: 20, top: 100, right: 74, bottom: 154, width: 54, height: 54 }, 1280, 800, 44);
  assert.equal(topLeft.side, "left");
  assert.equal(topLeft.vdir, "down");
  assert.equal(topLeft.left, "84px");
  assert.equal(topLeft.right, "auto");
  assert.equal(topLeft.top, "105px");
  assert.equal(topLeft.bottom, "auto");
});

function makeToastController(overrides: Partial<Parameters<typeof createOrbToastStackController>[0]> = {}) {
  let seq = 0;
  let clock = 0;
  const timers = new Map<number, { fn: () => void; ms: number }>();
  const views: OrbToastStackView[] = [];
  const ctrl = createOrbToastStackController({
    isPanelOpen: () => false,
    onRender: (view) => views.push(view),
    setTimeoutFn: (fn, ms) => {
      const id = ++seq;
      timers.set(id, { fn, ms });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeoutFn: (t) => {
      if (t !== undefined) timers.delete(t as unknown as number);
    },
    now: () => clock,
    ...overrides,
  });
  const runDue = () => {
    for (const [id, timer] of [...timers.entries()]) {
      timers.delete(id);
      timer.fn();
    }
  };
  return { ctrl, views, timers, runDue, tick: (ms: number) => (clock += ms) };
}

test("createOrbToastStackController shows at most 3 toasts with +N overflow, strict 4500ms TTL, hover pause/resume, promotion", () => {
  const { ctrl, views, timers, runDue, tick } = makeToastController();
  const items = ["t1", "t2", "t3", "t4", "t5"].map((id) => sampleItem(id, `Received 1 USDC (${id})`));

  ctrl.enqueue(items);
  let view = views.at(-1)!;
  assert.deepEqual(view.visible.map((item) => item.id), ["t1", "t2", "t3"]);
  assert.equal(view.hiddenCount, 2);
  assert.equal(view.expanded, false);
  // Only the three visible rows got dismiss timers; the queued pair waits for a slot.
  assert.equal(timers.size, 3);
  assert.ok([...timers.values()].every((timer) => timer.ms === ORB_TOAST_AUTO_DISMISS_MS));
  assert.equal(ORB_TOAST_AUTO_DISMISS_MS, 4_500);
  assert.equal(ORB_TOAST_MAX_VISIBLE, 3);

  // Hover after 1000ms freezes t1's countdown at 3500ms remaining; the other rows still expire.
  tick(1_000);
  ctrl.setEntryHovered("t1", true);
  assert.equal(timers.size, 2);
  runDue(); // t2 + t3 expire -> t4, t5 promote beneath the hovered t1.
  view = views.at(-1)!;
  assert.deepEqual(view.visible.map((item) => item.id), ["t1", "t4", "t5"]);
  assert.equal(view.hiddenCount, 0);
  assert.ok([...timers.values()].every((timer) => timer.ms === ORB_TOAST_AUTO_DISMISS_MS));

  // Leave re-arms the paused row with only its remaining 3500ms, not a fresh 4500ms.
  tick(500);
  ctrl.setEntryHovered("t1", false);
  assert.equal(timers.size, 3);
  assert.ok([...timers.values()].some((timer) => timer.ms === ORB_TOAST_AUTO_DISMISS_MS - 1_000));
  runDue();
  view = views.at(-1)!;
  assert.deepEqual(view.visible, []);
  assert.equal(view.hiddenCount, 0);
});

test("createOrbToastStackController +N overflow toggles expansion and panel open clears the stack", () => {
  const { ctrl, views } = makeToastController();
  const items = ["a1", "a2", "a3", "a4", "a5"].map((id) => sampleItem(id, `Ping ${id}`));
  ctrl.enqueue(items);
  assert.equal(views.at(-1)!.hiddenCount, 2);

  ctrl.toggleExpanded();
  let view = views.at(-1)!;
  assert.equal(view.expanded, true);
  assert.equal(view.visible.length, 5);
  assert.equal(view.hiddenCount, 0);

  ctrl.toggleExpanded();
  view = views.at(-1)!;
  assert.equal(view.expanded, false);
  assert.equal(view.visible.length, 3);
  assert.equal(view.hiddenCount, 2);

  // Re-queuing the same id never double-renders it.
  ctrl.enqueue([items[0]!]);
  assert.equal(views.at(-1)!.visible.length, 3);

  ctrl.onPanelOpen();
  view = views.at(-1)!;
  assert.deepEqual(view.visible, []);
  assert.equal(view.hiddenCount, 0);
  assert.equal(ctrl.hasContent(), false);
});

test("orb notification stack keeps data-stack suppression on the orb host while any row lives", () => {
  const documentElement = makeFakeElement();
  const host = makeFakeElement();
  const button = makeFakeElement();
  const pill = makeFakeElement();
  const label = makeFakeElement();
  const orb = makeFakeElement();
  const portalHost = makeFakeElement();
  portalHost.hidden = true;

  let callRowVisible = false;
  let toastRows = 0;
  const dom = bindOrbNotificationDom({
    host: host as unknown as HTMLElement,
    button: button as unknown as HTMLElement,
    pill: pill as unknown as HTMLElement,
    label: label as unknown as HTMLElement,
    orb: orb as unknown as HTMLElement,
    portalHost: portalHost as unknown as HTMLElement,
    mountTarget: documentElement as unknown as HTMLElement,
    defaultLabel: "Your Fazer wallet",
    getViewportWidth: () => 1280,
    getViewportHeight: () => 800,
    stack: {
      setCallRowVisible: (visible) => {
        callRowVisible = visible;
      },
      hasVisibleRows: () => callRowVisible || toastRows > 0,
      firstRowHeight: () => 44,
    },
  });

  // A toast alone keeps the portal mounted and suppression flag on, with no call row.
  toastRows = 1;
  dom.refreshVisibility();
  assert.equal(portalHost.hidden, false);
  assert.equal(button.dataset.stack, "");
  assert.equal(button.dataset.notify, "");
  assert.equal(callRowVisible, false);

  // A call row joins: row 0 shows, suppression stays.
  dom.revealPortal();
  assert.equal(callRowVisible, true);
  assert.equal(portalHost.dataset.call, undefined, "portal host never carries call state");
  assert.equal(button.dataset.stack, "");

  // Call ends while the toast remains: portal stays up, call flag clears.
  dom.hide();
  assert.equal(callRowVisible, false);
  assert.equal(portalHost.hidden, false);
  assert.equal(portalHost.dataset.call, undefined);
  assert.equal(button.dataset.stack, "");

  // Last row dismisses: portal drops and the hover pill is free to render again.
  toastRows = 0;
  dom.refreshVisibility();
  assert.equal(portalHost.hidden, true);
  assert.equal(host.dataset.stack, undefined);
  assert.equal(host.dataset.notify, undefined);
});

test("computeOrbNotifyPillWidth falls back cleanly when scrollWidth is 0 and clamps to viewport", () => {
  const zeroScroll = computeOrbNotifyPillWidth("Received 10.00 USDC", 0, 1280);
  assert.ok(zeroScroll >= 220 && zeroScroll <= 320);

  const narrowViewport = computeOrbNotifyPillWidth("Received 10.00 USDC from @jerallaire", 400, 300);
  assert.equal(narrowViewport, 272);

  const wideMeasured = computeOrbNotifyPillWidth("Hi", 290, 1280);
  assert.equal(wideMeasured, 290);
});

test("bindOrbNotificationDom + createOrbPillController mounts top-level unclipped portal pill, plays WAAPI hop + double-blink, and auto-closes after 5000ms", () => {
  const documentElement = makeFakeElement();
  const host = makeFakeElement();
  const button = makeFakeElement();
  const pill = makeFakeElement();
  const label = makeFakeElement();
  label.textContent = "Your Fazer wallet";
  const orb = makeFakeElement();
  const eyeLeft = makeFakeElement();
  const eyeRight = makeFakeElement();
  const portalHost = makeFakeElement();
  portalHost.hidden = true;
  const portalPill = makeFakeElement();
  const portalLabel = makeFakeElement();

  let seq = 0;
  const timers = new Map<number, { fn: () => void; ms: number }>();
  let frameSeq = 0;
  const frames = new Map<number, () => void>();
  let reducedMotion = false;

  const dom = bindOrbNotificationDom({
    host: host as unknown as HTMLElement,
    button: button as unknown as HTMLElement,
    pill: pill as unknown as HTMLElement,
    label: label as unknown as HTMLElement,
    orb: orb as unknown as HTMLElement,
    eyes: [eyeLeft as unknown as HTMLElement, eyeRight as unknown as HTMLElement],
    portalHost: portalHost as unknown as HTMLElement,
    portalPill: portalPill as unknown as HTMLElement,
    portalLabel: portalLabel as unknown as HTMLElement,
    mountTarget: documentElement as unknown as HTMLElement,
    defaultLabel: "Your Fazer wallet",
    getViewportWidth: () => 1280,
    getViewportHeight: () => 800,
    isReducedMotion: () => reducedMotion,
    requestFrame: (cb) => {
      const id = ++frameSeq;
      frames.set(id, cb);
      return id;
    },
    cancelFrame: (id) => {
      frames.delete(id);
    },
    setTimeoutFn: ((fn: () => void, ms: number) => {
      const id = ++seq;
      timers.set(id, { fn, ms });
      return id as unknown as ReturnType<typeof setTimeout>;
    }) as unknown as typeof setTimeout,
    clearTimeoutFn: (t) => {
      if (t !== undefined) timers.delete(t as unknown as number);
    },
  });

  const pillCtrl = createOrbPillController({
    isPanelOpen: () => false,
    onShow: (summary) => {
      dom.show(summary);
    },
    onHide: () => {
      dom.hide();
    },
    setTimeoutFn: ((fn: () => void, ms: number) => {
      const id = ++seq;
      timers.set(id, { fn, ms });
      return id as unknown as ReturnType<typeof setTimeout>;
    }) as unknown as typeof setTimeout,
    clearTimeoutFn: (t) => {
      if (t !== undefined) timers.delete(t as unknown as number);
    },
    now: () => 10_000,
  });

  // Notification arrives with scrollWidth === 0 (unmeasured Shadow DOM): mounts portal on documentElement & animates.
  pillCtrl.enqueue([sampleItem("p1", "Received 10.00 USDC on Arc Testnet")]);
  assert.equal(documentElement.children.length, 1);
  assert.equal(portalHost.parentNode, documentElement);
  assert.equal(portalHost.hidden, false);
  assert.equal(portalHost.dataset.active, undefined, "portal host never carries active state");
  assert.equal(portalHost.dataset.side, "right");
  assert.equal(portalHost.dataset.vdir, "up");
  assert.equal(portalHost.style.right, "90px");
  assert.equal(portalHost.style.top, "auto");
  assert.equal(portalHost.style.bottom, "71px");
  assert.equal(button.dataset.stack, "");
  assert.equal(portalHost.style.getPropertyPriority("position"), "important");
  assert.equal(portalHost.style.getPropertyPriority("z-index"), "important");
  assert.equal(portalHost.style.getPropertyPriority("display"), "important");
  assert.equal(portalHost.style.getPropertyValue("opacity"), "1");
  assert.equal(portalHost.style.getPropertyPriority("opacity"), "important");
  assert.equal(portalLabel.textContent, "Received 10.00 USDC on Arc Testnet");

  assert.equal(button.dataset.notify, "");
  assert.equal(button.dataset.notify, "");
  assert.equal(pill.dataset.notify, "");
  const pillWidthPx = Number.parseFloat(portalHost.style.getPropertyValue("--dots-notify-pill"));
  assert.ok(pillWidthPx >= 220 && pillWidthPx <= 320);

  assert.equal(button.dataset.attention, "");
  assert.equal(button.dataset.attention, "");
  assert.equal(portalPill.animations.length, 1);
  assert.equal(orb.animations.length, 1);
  assert.equal(eyeLeft.animations.length, 1);
  assert.equal(eyeRight.animations.length, 1);

  // Back-to-back show while data-attention is still active restarts via requestAnimationFrame.
  dom.show("New message from @alice");
  assert.equal(host.dataset.attention, undefined);
  assert.equal(frames.size, 1);
  const [fId, fCb] = [...frames.entries()][0]!;
  frames.delete(fId);
  fCb();
  assert.equal(button.dataset.attention, "");
  assert.equal(button.dataset.attention, "");
  assert.equal(portalPill.animations.length, 2);
  assert.equal(orb.animations.length, 2);

  // 700ms attention cleanup timer clears data-attention while keeping portal pill open.
  const attentionEntry = [...timers.entries()].find(([, v]) => v.ms === 700);
  assert.ok(attentionEntry);
  timers.delete(attentionEntry[0]);
  attentionEntry[1].fn();
  assert.equal(host.dataset.attention, undefined);
  assert.equal(button.dataset.attention, undefined);
  assert.equal(portalHost.hidden, false);

  // 5000ms auto-close timer hides portal cleanly and restores default hover label.
  const hideEntry = [...timers.entries()].find(([, v]) => v.ms === ORB_PILL_AUTO_CLOSE_MS);
  assert.ok(hideEntry);
  timers.delete(hideEntry[0]);
  hideEntry[1].fn();
  assert.equal(portalHost.hidden, true);
  assert.equal(portalHost.dataset.active, undefined);
  assert.equal(portalLabel.textContent, "");
  assert.equal(host.dataset.notify, undefined);
  assert.equal(label.textContent, "Your Fazer wallet");

  // Reduced motion still renders crisp notification pill + subtle single blink, skipping WAAPI bounce.
  reducedMotion = true;
  pillCtrl.enqueue([sampleItem("p2", "Refund received: 5.00 USDC")]);
  assert.equal(portalHost.hidden, false);
  assert.equal(portalHost.style.getPropertyValue("opacity"), "1");
  assert.equal(portalHost.style.getPropertyPriority("display"), "important");
  assert.equal(portalLabel.textContent, "Refund received: 5.00 USDC");
  assert.equal(button.dataset.attention, "");
  assert.equal(button.dataset.blink, "");
  assert.equal(orb.animations.length, 2);
});

test("queued force: true poll never coalesces into stale in-flight poll and completes sub-100ms delivery", async () => {
  let state: OrbNotifyStorageState = {
    cursor: "cur-0",
    etag: 'W/"cur-0:0"',
    seenIds: [],
    lastPollAt: 1000,
    authBackoffUntil: 0,
  };
  let resolveFirstFetch!: (res: Response) => void;
  let notifyFirstFetchStarted!: () => void;
  const firstFetchStarted = new Promise<void>((resolve) => {
    notifyFirstFetchStarted = resolve;
  });
  const fetchUrls: string[] = [];
  const delivered: OrbNotifyMessage[] = [];
  const item = sampleItem("instant-1", "Received 10.00 USDC on Arc Testnet");

  const watcher = createBackgroundNotificationWatcher({
    webOrigin: "https://fazer.pro",
    getIdleState: async () => "active",
    getState: async () => state,
    setState: async (next) => {
      state = next;
    },
    fetchFn: ((input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString();
      fetchUrls.push(url);
      if (fetchUrls.length === 1) {
        return new Promise<Response>((resolve) => {
          resolveFirstFetch = resolve;
          notifyFirstFetchStarted();
        });
      }
      return Promise.resolve(
        new Response(JSON.stringify({ items: [item], cursor: "cur-instant" }), {
          status: 200,
          headers: { ETag: 'W/"cur-instant:1"' },
        }),
      );
    }) as typeof fetch,
    getActiveTabId: async () => 77,
    sendToTab: async (_tabId, msg) => {
      delivered.push(msg);
      return true;
    },
    now: () => 10_000,
  });

  // Start routine background poll (includes cached etag) BEFORE webhook commits.
  const firstPollPromise = watcher.poll();
  await firstFetchStarted;

  // Webhook SSE fires -> force: true poll arrives while first poll is still in flight.
  const forcedStartMs = performance.now();
  const forcedPromise = watcher.poll({ force: true });

  // Routine poll #1 returns 304; watcher must immediately execute fresh forced fetch #2 without etag.
  resolveFirstFetch(new Response(null, { status: 304 }));
  const [firstOutcome, forcedOutcome] = await Promise.all([firstPollPromise, forcedPromise]);
  const forcedDurationMs = performance.now() - forcedStartMs;

  assert.deepEqual(firstOutcome, { polled: true, delivered: 0, reason: "not_modified", status: 304 });
  assert.deepEqual(forcedOutcome, { polled: true, delivered: 1, status: 200 });
  assert.equal(fetchUrls.length, 2);
  assert.ok(fetchUrls[0].includes("etag="), "routine poll should send cached etag");
  assert.ok(!fetchUrls[1].includes("etag="), "forced poll must bypass etag cache");
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].items[0].id, "instant-1");
  assert.ok(forcedDurationMs < 100, `expected sub-100ms chained force delivery, got ${forcedDurationMs.toFixed(2)}ms`);

  // Verify sub-second timing constants & wiring across orb pipeline and live wallet SSE bridge.
  assert.ok(ORB_ACTIVE_INTERVAL_MS <= 4_000);
  assert.ok(ORB_PILL_GAP_MS < 100);
  assert.ok(ORB_FOCUS_BURST_DELAYS_MS[0] < 1_000);
  const contentSrc = readFileSync(new URL("./content.ts", import.meta.url), "utf8");
  assert.ok(contentSrc.includes("opacity 60ms ease-out !important"));
  const bgSrc = readFileSync(new URL("./background.ts", import.meta.url), "utf8");
  assert.ok(bgSrc.includes("ORB_FOCUS_BURST_DELAYS_MS"));
  const liveWalletSrc = readFileSync(new URL("../../web/src/lib/use-live-wallet.ts", import.meta.url), "utf8");
  assert.ok(liveWalletSrc.includes('new CustomEvent("fazer:notification-event"'));
});

test("formatOrbEventSummary formats all high-value events with concise ASCII copy and smart truncation", () => {
  assert.equal(formatCompactUsdcAmount("100.00"), "100");
  assert.equal(formatCompactUsdcAmount("10.50"), "10.50");
  // Stock/crypto precision is semantic: fractional amounts must never round or collapse to zero,
  // mirroring compactNotificationAmount in apps/web/src/lib/notification-assets.ts.
  assert.equal(formatCompactUsdcAmount("0.001012"), "0.001012");
  assert.equal(formatCompactUsdcAmount("0.00000025"), "0.00000025");
  assert.equal(formatCompactUsdcAmount("1.23456789"), "1.23456789");
  assert.equal(formatCompactUsdcAmount("0.10"), "0.10");
  assert.equal(formatCompactUsdcAmount("250.00000000"), "250");
  assert.equal(formatCompactUsdcAmount("0.001012 SPACEX"), "0.001012");
  assert.equal(formatShortChainName("Arc Testnet"), "Arc");
  assert.equal(formatShortChainName("OP Sepolia"), "Optimism");

  // 1. USDC Received (whole & fractional, short chain names)
  assert.equal(
    formatOrbEventSummary({
      type: "payment",
      category: "payment",
      title: "USDC Received",
      body: "Received 100.00 USDC on Arc Testnet.",
      amount: "100.00",
      chain: "Arc Testnet",
    }),
    "100 USDC received on Arc",
  );
  assert.equal(
    formatOrbEventSummary({
      type: "payment",
      category: "payment",
      title: "USDC Received",
      body: "Received 10.50 USDC on Base Sepolia.",
      amount: "10.50",
      chain: "base",
    }),
    "10.50 USDC received on Base",
  );

  // 2. CCTP Bridge Completed
  assert.equal(
    formatOrbEventSummary({
      type: "payment",
      category: "bridge",
      title: "CCTP Bridge Completed",
      body: "Minted 50.00 USDC on Base Sepolia.",
      amount: "50.00",
      chain: "Base Sepolia",
    }),
    "50 USDC arrived on Base",
  );

  // 3. Social Claim Completed
  assert.equal(
    formatOrbEventSummary({
      type: "payment",
      category: "payment",
      title: "Payment Claimed",
      body: "@alex claimed 25.00 USDC on X.",
      amount: "25.00",
      handle: "alex",
    }),
    "@alex claimed your 25 USDC",
  );

  // 4. Escrow Refund Returned
  assert.equal(
    formatOrbEventSummary({
      type: "payment",
      category: "payment",
      title: "Payment Refunded",
      body: "Your 15.00 USDC transfer expired unclaimed and has been refunded.",
      amount: "15.00",
    }),
    "Refunded 15 USDC",
  );

  // 5. Payment Request
  assert.equal(
    formatOrbEventSummary({
      type: "payment",
      category: "payment",
      title: "Payment Request",
      body: "@priya requested 20.00 USDC",
      amount: "20.00",
      handle: "priya",
    }),
    "@priya requested 20 USDC",
  );

  // 5b. Payment Sent (compact copy + platform badge for X, Discord, GitHub, Farcaster, Telegram, Google)
  assert.equal(
    formatOrbEventSummary({
      type: "payment",
      category: "payment",
      title: "Payment Sent",
      body: "1.0005 USDC is waiting to be claimed by @circle on X to claim.",
    }),
    "1.0005 USDC Sent To @circle",
  );
  assert.equal(
    formatOrbEventSummary({
      type: "payment",
      category: "payment",
      title: "Payment Sent",
      body: "Sent 1.000000 USDC to @elena on Discord.",
    }),
    "1 USDC Sent To @elena",
  );
  for (const [label, expected] of [
    ["X", "x"],
    ["Discord", "discord"],
    ["GitHub", "github"],
    ["Farcaster", "farcaster"],
    ["Telegram", "telegram"],
    ["Google", "google"],
  ] as const) {
    const pres = describeOrbPillPresentation("1.0005 USDC Sent To @circle", {
      type: "payment",
      category: "payment",
      title: "Payment Sent",
      body: `1.0005 USDC is waiting to be claimed by @circle on ${label} to claim.`,
    });
    assert.equal(pres.visualKind, "platform");
    assert.equal(pres.platformBadge, expected);
    assert.equal(pres.primaryText, "1.0005 USDC Sent To @circle");
  }

  // 6. New Chat Message (compact + truncated long preview + zero emojis/em-dashes)
  assert.equal(
    formatOrbEventSummary({
      type: "system",
      category: "chat",
      title: "Dv",
      body: "sent you a message",
      handle: "Dv",
      preview: `Hey good morning da ${String.fromCharCode(0x2014)} 🚀`,
    }),
    "Message from @Dv: Hey good morning da -",
  );
  const longChat = formatOrbEventSummary({
    type: "system",
    category: "chat",
    title: "alice",
    body: "sent you a message",
    handle: "alice",
    preview: "Can we review the cross-chain settlement timing tomorrow morning please?",
  });
  assert.ok(longChat.startsWith("Message from @alice: Can we review"));
  assert.ok(longChat.endsWith("..."));
  assert.ok(computeOrbNotifyPillWidth(longChat, 0, 1280) <= 320);

  // 7. Incoming Call
  const incomingCallItem: OrbNotificationItem = {
    id: "call-1",
    type: "system",
    category: "call",
    title: "Incoming call",
    body: "Voice call",
    summary: "",
    handle: "dev",
    createdAt: "2026-11-29T10:00:00.000Z",
    url: "/chat?conversation=c1",
    route: "/chat?conversation=c1",
  };
  assert.equal(formatOrbSummary(incomingCallItem), "Incoming call from @dev");
  assert.equal(isIncomingCallNotification(incomingCallItem), true);
  assert.equal(resolveOrbNotificationRoute(incomingCallItem), "/chat?conversation=c1");

  // 8. Security & Failure Alerts (no em dashes)
  assert.equal(
    formatOrbEventSummary({
      type: "security",
      category: "security",
      title: "New sign-in",
      body: "Signed in on Chrome.",
    }),
    "New sign-in on Chrome",
  );
  assert.equal(
    formatOrbEventSummary({
      type: "payment",
      category: "bridge",
      title: "Bridge needs your action",
      body: "We couldn't finish your bridge automatically.",
    }),
    "Bridge failed - funds safe",
  );
  assert.equal(
    formatOrbEventSummary({
      type: "payment",
      category: "payment",
      title: "Transfer failed",
      body: "Transfer failed on Arc Testnet.",
    }),
    "Transfer failed - funds safe",
  );
});

test("anti-spam filter drops noisy events and incoming calls use the remaining 45s ring window with data-call pulse", () => {
  for (const noisy of [
    sampleItem("n-1", "Settings saved"),
    { ...sampleItem("n-2", "Address copied"), title: "Address copied", body: "Copied to clipboard" },
    { ...sampleItem("n-3", "Send initiated"), title: "Send initiated", body: "Submitting tx" },
  ]) {
    assert.equal(shouldDisplayOrbNotification(noisy), false);
  }
  assert.equal(
    shouldDisplayOrbNotification({ ...sampleItem("n-4", "Payment Sent"), title: "Payment Sent", body: "10 USDC waiting" }),
    true,
  );

  let seq = 0;
  const timers = new Map<number, { fn: () => void; ms: number }>();
  const shown: string[] = [];
  const host = makeFakeElement();
  const button = makeFakeElement();
  const pill = makeFakeElement();
  const label = makeFakeElement();
  const orb = makeFakeElement();
  const portalHost = makeFakeElement();
  const portalPill = makeFakeElement();
  const portalLabel = makeFakeElement();

  const dom = bindOrbNotificationDom({
    host: host as unknown as HTMLElement,
    button: button as unknown as HTMLElement,
    pill: pill as unknown as HTMLElement,
    label: label as unknown as HTMLElement,
    orb: orb as unknown as HTMLElement,
    portalHost: portalHost as unknown as HTMLElement,
    portalPill: portalPill as unknown as HTMLElement,
    portalLabel: portalLabel as unknown as HTMLElement,
    defaultLabel: "Your Fazer wallet",
  });

  const ctrl = createOrbPillController({
    isPanelOpen: () => false,
    onShow: (summary, item) => {
      shown.push(summary);
      dom.show(summary, item);
    },
    onHide: () => dom.hide(),
    setTimeoutFn: (fn, ms) => {
      const id = ++seq;
      timers.set(id, { fn, ms });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeoutFn: (t) => {
      if (t !== undefined) timers.delete(t as unknown as number);
    },
    now: () => Date.parse("2026-11-29T10:00:01.000Z"),
  });

  // Noisy item is filtered out; incoming call shows only for its remaining server ring window.
  ctrl.enqueue([
    { ...sampleItem("noisy-1", "Settings saved"), title: "Settings saved", body: "Saved preferences" },
    {
      id: "call-ring-1",
      type: "system",
      category: "call",
      title: "Incoming call",
      body: "Voice call",
      summary: "Incoming call from @dev",
      handle: "dev",
      createdAt: "2026-11-29T10:00:00.000Z",
      url: "/chat",
      route: "/chat",
    },
  ]);

  assert.deepEqual(shown, ["Incoming call from @dev"]);
  assert.equal(ORB_CALL_RING_MS, 45_000);
  const callTimer = [...timers.values()].find((v) => v.ms === ORB_CALL_RING_MS - 1_000);
  assert.ok(callTimer, "incoming call should use the remaining server ring window, not restart 45s locally");
  assert.equal(button.dataset.call, "");
  assert.equal(portalHost.dataset.call, undefined, "portal host never carries call state");
  assert.equal(ctrl.getCurrentItem()?.route, "/chat");

  ctrl.dismiss();
  assert.equal(button.dataset.call, undefined);
  assert.equal(portalHost.dataset.call, undefined);
});

test("watcher surfaces live ringing call immediately and clears pill via onCallEnded when call terminates", async () => {
  let state: OrbNotifyStorageState = { ...DEFAULT_ORB_NOTIFY_STATE, baselineHydrated: true };
  let activeCallId: string | null = "call-live-1";
  const shown: string[] = [];
  let hidden = 0;

  const pill = createOrbPillController({
    isPanelOpen: () => false,
    onShow: (summary) => shown.push(summary),
    onHide: () => {
      hidden += 1;
    },
  });

  const endedCalls: string[] = [];
  const callItem: OrbNotificationItem = {
    id: "incoming-call:call-live-1",
    type: "system",
    category: "call",
    title: "Incoming call",
    body: "Incoming call from @dev",
    summary: "Incoming call from @dev",
    handle: "@dev",
    callId: "call-live-1",
    createdAt: "2026-11-29T11:00:00.000Z",
    url: "/chat?conversation=conv-1&callId=call-live-1&callAction=accept&answerCall=call-live-1",
    route: "/chat?conversation=conv-1&callId=call-live-1&callAction=accept&answerCall=call-live-1",
  };

  let pollNum = 0;
  const watcher = createBackgroundNotificationWatcher({
    webOrigin: "https://fazer.pro",
    getIdleState: async () => "idle",
    getState: async () => state,
    setState: async (next) => {
      state = next;
    },
    fetchFn: (async () => {
      pollNum += 1;
      if (pollNum === 1) {
        return new Response(JSON.stringify({ items: [callItem], cursor: "cur-0", activeCallId: "call-live-1", liveCallId: "call-live-1" }), {
          status: 200,
          headers: { ETag: 'W/"cur-0:0:call-live-1:call-live-1"' },
        });
      }
      activeCallId = null;
      return new Response(JSON.stringify({ items: [], cursor: "cur-0", activeCallId: null, liveCallId: null }), {
        status: 200,
        headers: { ETag: 'W/"cur-0:0:no-ringing:no-live"' },
      });
    }) as typeof fetch,
    getActiveTabId: async () => 91,
    sendToTab: async (_tabId, msg) => {
      pill.enqueue(msg.items);
      return true;
    },
    onCallEnded: async (callId) => {
      endedCalls.push(callId);
      pill.dismissCall(callId);
    },
    now: () => 20_000,
  });

  const first = await watcher.poll({ force: true });
  assert.deepEqual(first, { polled: true, delivered: 1, status: 200 });
  assert.deepEqual(shown, ["Incoming call from @dev"]);
  assert.equal(pill.isShowing(), true);
  assert.equal(activeCallId, "call-live-1");

  const second = await watcher.poll({ force: true });
  assert.deepEqual(second, { polled: true, delivered: 0, status: 200 });
  assert.deepEqual(endedCalls, ["call-live-1"]);
  assert.equal(pill.isShowing(), false);
  assert.equal(hidden, 1);
  pill.teardown();
});

test("watcher keeps liveCallId through ringing-to-accepted and only treats its disappearance as terminal", async () => {
  let state: OrbNotifyStorageState = { ...DEFAULT_ORB_NOTIFY_STATE, baselineHydrated: true };
  let pollNum = 0;
  const endedCalls: Array<[string, string]> = [];
  const watcher = createBackgroundNotificationWatcher({
    webOrigin: "https://fazer.pro",
    getIdleState: async () => "active",
    getState: async () => state,
    setState: async (next) => {
      state = next;
    },
    fetchFn: (async () => {
      pollNum += 1;
      const body = pollNum === 1
        ? { items: [], cursor: "cur-0", activeCallId: "call-live-2", liveCallId: "call-live-2" }
        : pollNum === 2
          ? { items: [], cursor: "cur-0", activeCallId: null, liveCallId: "call-live-2" }
          : { items: [], cursor: "cur-0", activeCallId: null, liveCallId: null };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { ETag: `W/"cur-${pollNum}"` },
      });
    }) as typeof fetch,
    getActiveTabId: async () => 91,
    sendToTab: async () => true,
    onCallEnded: async (callId, reason) => {
      endedCalls.push([callId, reason]);
    },
  });

  await watcher.poll({ force: true });
  assert.deepEqual(endedCalls, []);
  await watcher.poll({ force: true });
  assert.deepEqual(endedCalls, [["call-live-2", "ringing-ended"]], "ringing end is signaled so non-owner ringing pills clear");
  await watcher.poll({ force: true });
  assert.deepEqual(
    endedCalls,
    [["call-live-2", "ringing-ended"], ["call-live-2", "terminal"]],
    "liveCallId disappearance signals the actual terminal transition",
  );
});

test("watcher drops an undelivered pending ring once that call is no longer ringing", async () => {
  let state: OrbNotifyStorageState = { ...DEFAULT_ORB_NOTIFY_STATE, baselineHydrated: true };
  let pollNum = 0;
  let ack = false;
  let sendAttempts = 0;
  const callItem: OrbNotificationItem = {
    ...sampleItem("incoming-call:pending-cancelled"),
    category: "call",
    title: "Incoming call",
    summary: "Incoming call from @dev",
    createdAt: new Date().toISOString(),
    callId: "pending-cancelled",
  };
  const watcher = createBackgroundNotificationWatcher({
    webOrigin: "https://fazer.pro",
    getIdleState: async () => "active",
    getState: async () => state,
    setState: async (next) => {
      state = next;
    },
    fetchFn: (async () => {
      pollNum += 1;
      const body = pollNum === 1
        ? { items: [callItem], cursor: "cur-ring", activeCallId: "pending-cancelled", liveCallId: "pending-cancelled" }
        : { items: [], cursor: "cur-ended", activeCallId: null, liveCallId: null };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { ETag: `W/"cur-${pollNum}"` },
      });
    }) as typeof fetch,
    getActiveTabId: async () => 91,
    sendToTab: async () => {
      sendAttempts += 1;
      return ack;
    },
  });

  const first = await watcher.poll({ force: true });
  assert.equal(first.delivered, 0, "the first ring is pending because display was not acknowledged");
  assert.equal(sendAttempts, 1);
  ack = true;
  const second = await watcher.poll({ force: true });
  assert.equal(second.delivered, 0, "cancelled pending ring must never appear later");
  assert.equal(sendAttempts, 1, "no second delivery attempt is made for a dead pending ring");
});

test("watcher restores persisted liveCallId across worker restarts and clears when server says it ended", async () => {
  let state: OrbNotifyStorageState = {
    ...DEFAULT_ORB_NOTIFY_STATE,
    baselineHydrated: true,
    activeCallId: null,
    liveCallId: "call-before-restart",
  };
  const endedCalls: Array<[string, string]> = [];
  const watcher = createBackgroundNotificationWatcher({
    webOrigin: "https://fazer.pro",
    getIdleState: async () => "active",
    getState: async () => state,
    setState: async (next) => {
      state = next;
    },
    fetchFn: (async () => new Response(JSON.stringify({ items: [], cursor: "cur-0", activeCallId: null, liveCallId: null }), {
      status: 200,
      headers: { ETag: 'W/"cur-0:no-live"' },
    })) as typeof fetch,
    getActiveTabId: async () => null,
    sendToTab: async () => true,
    onCallEnded: async (callId, reason) => {
      endedCalls.push([callId, reason]);
    },
  });

  const outcome = await watcher.poll({ force: true });
  assert.equal(outcome.status, 200);
  assert.deepEqual(endedCalls, [["call-before-restart", "terminal"]]);
  assert.equal(state.liveCallId, null);
});

interface FakeDomNode {
  tagName: string;
  className: string;
  tabIndex: number;
  type: string;
  textContent: string;
  scrollWidth: number;
  offsetWidth: number;
  isConnected: boolean;
  parentNode: unknown;
  dataset: Record<string, string | undefined>;
  children: FakeDomNode[];
  style: CSSStyleDeclaration;
  setAttribute: (name: string, value: string) => void;
  getAttribute: (name: string) => string | null;
  removeAttribute: (name: string) => void;
  append: (...nodes: FakeDomNode[]) => void;
  addEventListener: (type: string, fn: (e: unknown) => void) => void;
  dispatch: (type: string, extra?: Record<string, unknown>) => void;
}

function createFakeDomDocument() {
  const createdTags: string[] = [];
  const makeNode = (tagName: string): FakeDomNode => {
    createdTags.push(tagName.toLowerCase());
    const attrs = new Map<string, string>();
    const listeners = new Map<string, Array<(e: unknown) => void>>();
    const dataset: Record<string, string | undefined> = {};
    const children: FakeDomNode[] = [];
    const node: FakeDomNode = {
      tagName: tagName.toUpperCase(),
      className: "",
      tabIndex: 0,
      type: "",
      textContent: "",
      scrollWidth: 0,
      offsetWidth: 0,
      isConnected: true,
      parentNode: null as unknown,
      dataset,
      children,
      style: makeFakeElement().style,
      setAttribute(name: string, value: string) {
        attrs.set(name, value);
        if (name.startsWith("data-")) {
          dataset[name.slice(5)] = value;
        }
      },
      getAttribute(name: string) {
        return attrs.get(name) ?? null;
      },
      removeAttribute(name: string) {
        attrs.delete(name);
      },
      append(...nodes: FakeDomNode[]) {
        for (const child of nodes) {
          child.parentNode = node;
          children.push(child);
        }
      },
      addEventListener(type: string, fn: (e: unknown) => void) {
        const list = listeners.get(type) ?? [];
        list.push(fn);
        listeners.set(type, list);
      },
      dispatch(type: string, extra: Record<string, unknown> = {}) {
        let stopped = false;
        const event = {
          type,
          // The fake DOM simulates real user input, which browsers always stamp as trusted;
          // a test for synthetic-script behavior opts out by passing isTrusted: false.
          isTrusted: true,
          stopPropagation() {
            stopped = true;
          },
          preventDefault() {},
          ...extra,
        };
        for (const fn of listeners.get(type) ?? []) fn(event);
        if (!stopped && node.parentNode && typeof (node.parentNode as { dispatch?: unknown }).dispatch === "function") {
          (node.parentNode as { dispatch: (t: string, e: Record<string, unknown>) => void }).dispatch(type, extra);
        }
      },
    };
    return node;
  };
  return {
    createdTags,
    doc: {
      createElement: (tag: string) => makeNode(tag),
      createElementNS: (_ns: string, tag: string) => makeNode(tag),
    } as unknown as Document,
  };
}

function collectNodes(root: { tagName: string; getAttribute: (k: string) => string | null; children: unknown[] }): Array<typeof root> {
  const out = [root];
  for (const child of root.children as Array<typeof root>) {
    out.push(...collectNodes(child));
  }
  return out;
}

test("Dynamic Island orb pill uses zero external images, reuses DOM nodes, has no colored left border, and renders rich inline variants", () => {
  const { doc, createdTags } = createFakeDomDocument();
  const opened: string[] = [];
  const accepted: Array<string | null> = [];
  const declined: Array<string | null> = [];

  const pillDom = createOrbNotificationPillDom(doc, {
    onOpen: (p) => opened.push(p.primaryText),
    onAcceptCall: (callId) => accepted.push(callId),
    onDeclineCall: (callId) => declined.push(callId),
  });

  const initialTagCount = createdTags.length;
  const pillRef = pillDom.pill;
  const labelRef = pillDom.label;

  // 1. Incoming Call (iPhone Dynamic Island style with preset avatar + Accept/Decline actions).
  const callItem: OrbNotificationItem = {
    id: "incoming-call:call-1",
    type: "system",
    category: "call",
    title: "Incoming call",
    body: "Incoming call from @dev",
    summary: "Incoming call from @dev",
    handle: "@dev",
    avatar: "astro-bot",
    callId: "call-1",
    createdAt: "2026-11-29T12:00:00.000Z",
    url: "/chat?callId=call-1&callAction=accept&answerCall=call-1",
    route: "/chat?callId=call-1&callAction=accept&answerCall=call-1",
  };
  const callPres = describeOrbPillPresentation(callItem.summary, callItem);
  assert.equal(callPres.layout, "call");
  assert.equal(callPres.visualKind, "avatar");
  assert.equal(callPres.avatarPreset, "astro-bot");
  assert.equal(callPres.captionAbove, false);
  assert.equal(callPres.secondaryText, null);
  assert.equal(callPres.primaryText, "@dev");

  pillDom.render(callPres, callItem.summary);
  assert.equal(pillDom.pill.dataset.layout, "call");
  assert.equal(pillDom.pill.dataset.visual, "avatar");
  assert.equal(pillDom.caption.textContent, "");
  assert.equal(pillDom.caption.dataset.visible, undefined);
  assert.equal(pillDom.label.textContent, "@dev");

  const fakeAccept = pillDom.acceptButton as unknown as { dispatch: (t: string, e?: Record<string, unknown>) => void };
  const fakeDecline = pillDom.declineButton as unknown as { dispatch: (t: string) => void };
  fakeDecline.dispatch("click");
  // Accepting arms only through a genuine gesture: trusted keydown, then the click it produces.
  fakeAccept.dispatch("click");
  assert.deepEqual(accepted, [], "a bare click never accepts - no genuine gesture armed it");
  fakeAccept.dispatch("keydown", { key: "Enter" });
  fakeAccept.dispatch("click");
  assert.deepEqual(declined, ["call-1"]);
  assert.deepEqual(accepted, ["call-1"]);
  assert.deepEqual(opened, [], "clicking action buttons must not double-trigger container onOpen");
  // Even if a shadow-DOM click unusually reaches the pill bubble listener, the composed path
  // still proves it began on an action control and must never fall through to ORB_OPEN_URL.
  (pillDom.pill as unknown as { dispatch: (t: string, e?: Record<string, unknown>) => void }).dispatch("click", {
    composedPath: () => [pillDom.acceptButton],
  });
  (pillDom.pill as unknown as { dispatch: (t: string, e?: Record<string, unknown>) => void }).dispatch("keydown", {
    key: "Enter",
    target: pillDom.acceptButton,
  });
  assert.deepEqual(opened, [], "leaked action clicks or keydowns must never open/focus Fazer");

  // 2. USDC Received + Bridge Arrived with inline USDC SVG + chain mini-badges.
  for (const chain of ["Arc", "Base", "Arbitrum", "Optimism", "Polygon"]) {
    const usdcItem: OrbNotificationItem = {
      id: `usdc-${chain}`,
      type: "payment",
      category: chain === "Arc" ? "payment" : "bridge",
      title: chain === "Arc" ? "USDC Received" : "CCTP Bridge Completed",
      body: chain === "Arc" ? `Received 100.00 USDC on ${chain}.` : `Minted 50.00 USDC on ${chain}.`,
      summary: chain === "Arc" ? `100 USDC received on ${chain}` : `50 USDC arrived on ${chain}`,
      amount: chain === "Arc" ? "100.00" : "50.00",
      chain,
      createdAt: "2026-11-29T12:01:00.000Z",
      url: "/activity",
    };
    const p = describeOrbPillPresentation(usdcItem.summary, usdcItem);
    assert.equal(p.layout, "single");
    assert.equal(p.visualKind, "usdc");
    assert.equal(p.chainBadge, chain);
    pillDom.render(p, usdcItem.summary);
    assert.equal(pillDom.pill.dataset.visual, "usdc");
    assert.equal(pillDom.caption.dataset.visible, undefined);
    assert.equal(pillDom.subline.dataset.visible, undefined);
  }

  // 2b. Deposit notifications: the generic "Deposit Received" title must never parse as a
  // DEPOSIT ticker - the USDC logo and Base chain badge come from the body instead.
  const depositItem: OrbNotificationItem = {
    id: "depo-1",
    type: "payment",
    category: "payment",
    title: "Deposit Received",
    body: "+2 USDC received on Base",
    summary: "+2 USDC received on Base",
    createdAt: "2026-11-29T12:01:30.000Z",
    url: "/activity",
  };
  const depoPres = describeOrbPillPresentation(depositItem.summary, depositItem);
  assert.equal(depoPres.visualKind, "usdc");
  assert.equal(depoPres.chainBadge, "Base");

  // 2c. The same row with already-poisoned persisted metadata still heals to USDC.
  const poisonedPres = describeOrbPillPresentation(depositItem.summary, { ...depositItem, assetSymbol: "DEPOSIT" });
  assert.equal(poisonedPres.visualKind, "usdc");

  // 2d. A tokenized-stock deposit renders the real stock icon via the asset visual.
  const stockItem: OrbNotificationItem = {
    id: "depo-2",
    type: "payment",
    category: "payment",
    title: "NFLX Received",
    body: "+1.5 NFLX received on Base",
    summary: "+1.5 NFLX received on Base",
    createdAt: "2026-11-29T12:01:40.000Z",
    url: "/activity",
  };
  const stockPres = describeOrbPillPresentation(stockItem.summary, stockItem);
  assert.equal(stockPres.visualKind, "asset");
  assert.equal(stockPres.assetSymbol, "NFLX");
  assert.equal(stockPres.chainBadge, "Base");
  assert.ok(orbTokenIconDataUri("NFLX")?.startsWith("data:image/png;base64,"));
  assert.ok(orbTokenIconDataUri("ETH")?.startsWith("data:image/svg+xml;base64,"));
  pillDom.render(stockPres, stockItem.summary);
  assert.equal(pillDom.pill.dataset.visual, "asset");
  // ...and the chain badge still activates for the non-USDC asset visual.
  assert.equal(stockPres.chainBadge, "Base");
  // An asset render never leaks into the next one: a following USDC row resets the visual.
  pillDom.render(depoPres, depositItem.summary);
  assert.equal(pillDom.pill.dataset.visual, "usdc");

  // 2e. An asset the orb has no packaged icon for falls back to the circular Fazer logo visual.
  const unknownPres = describeOrbPillPresentation("+5 ZZZZZ received on Base", {
    ...stockItem,
    title: "ZZZZZ Received",
    body: "+5 ZZZZZ received on Base",
  });
  assert.equal(unknownPres.visualKind, "fazer");

  // 2f. Every seeded tokenized stock and ETH has a real generated data URI - never empty, never USDC.
  for (const symbol of ["ETH", "NFLX", "COIN", "AAPL", "TSLA", "META", "AMZN", "MSFT", "NVDA", "MCD", "GOOGL", "CRCL", "SPACEX"]) {
    assert.ok((orbTokenIconDataUri(symbol)?.length ?? 0) > 100, `${symbol} icon missing`);
  }
  assert.equal(orbTokenIconDataUri("USDC"), null);
  assert.equal(orbTokenIconDataUri("ZZZZZ"), null);

  // 3. Chat Message 2-line stack ("@Dv" + "Hey good morning da").
  const chatItem: OrbNotificationItem = {
    id: "chat-1",
    type: "system",
    category: "chat",
    title: "Dv",
    body: "sent you a message",
    summary: "Message from @Dv: Hey good morning da",
    handle: "Dv",
    preview: "Hey good morning da",
    createdAt: "2026-11-29T12:02:00.000Z",
    url: "/chat",
  };
  const chatPres = describeOrbPillPresentation(chatItem.summary, chatItem);
  assert.equal(chatPres.layout, "stack");
  assert.equal(chatPres.visualKind, "avatar");
  assert.equal(chatPres.primaryText, "@Dv");
  assert.equal(chatPres.secondaryText, "Hey good morning da");
  assert.ok(chatPres.avatarPreset in FAZER_ORB_AVATAR_PRESETS);
  pillDom.render(chatPres, chatItem.summary);
  assert.equal(pillDom.pill.dataset.layout, "stack");
  assert.equal(pillDom.subline.textContent, "Hey good morning da");
  assert.equal(pillDom.subline.dataset.visible, "");

  // 4. Claim, Refund, Security, Alert variants + fallback blue orb avatar.
  assert.equal(resolveOrbAvatarPreset(null, null), "fazer-blue");
  assert.equal(resolveOrbAvatarPreset("/ai-avatars/nova-ai.svg", "@dev"), "nova-ai");
  const refundPres = describeOrbPillPresentation("Refunded 15 USDC");
  assert.equal(refundPres.visualKind, "refund");
  const secPres = describeOrbPillPresentation("New sign-in on Chrome");
  assert.equal(secPres.visualKind, "security");
  const claimPres = describeOrbPillPresentation("@alex claimed your 25 USDC");
  assert.equal(claimPres.visualKind, "avatar");
  const alertPres = describeOrbPillPresentation("Bridge failed - funds safe");
  assert.equal(alertPres.visualKind, "alert");
  pillDom.render(refundPres, refundPres.primaryText);
  pillDom.render(secPres, secPres.primaryText);
  pillDom.render(claimPres, claimPres.primaryText);
  pillDom.render(alertPres, alertPres.primaryText);

  // Verify DOM nodes are reused with ZERO new elements created across renders and ZERO <img> elements.
  assert.equal(createdTags.length, initialTagCount);
  assert.equal(pillDom.pill, pillRef);
  assert.equal(pillDom.label, labelRef);
  assert.ok(!createdTags.includes("img"), "orb notification pill must never create <img> tags");
  const allNodes = collectNodes(pillDom.pill as unknown as { tagName: string; getAttribute: (k: string) => string | null; children: unknown[] });
  assert.ok(allNodes.every((n) => n.tagName !== "IMG"));
  assert.ok(allNodes.every((n) => !String(n.getAttribute("src") ?? "").startsWith("http")));
  assert.ok(allNodes.some((n) => n.tagName === "SVG"));

  // Verify Apple / Dynamic Island CSS styling: hairline --fazer-surface-edge all around, zero border-left strip,
  // and symmetric solid red/green call action buttons with crisp white filled icons.
  assert.ok(NOTIFY_PILL_STYLE.includes("border-radius: 999px"));
  assert.ok(NOTIFY_PILL_STYLE.includes("border-radius: 24px"));
  assert.ok(NOTIFY_PILL_STYLE.includes("border: 1px solid var(--fazer-surface-edge"));
  assert.ok(!NOTIFY_PILL_STYLE.includes("border-left"));
  assert.ok(NOTIFY_PILL_STYLE.includes(".notify-action-decline { background: #ef4444; color: #ffffff; }"));
  assert.ok(NOTIFY_PILL_STYLE.includes(".notify-action-decline:hover { background: #dc2626; transform: scale(1.08); }"));
  assert.ok(NOTIFY_PILL_STYLE.includes(".notify-action-accept { background: #16a34a; color: #ffffff; }"));
  assert.ok(!NOTIFY_PILL_STYLE.includes("rgba(220, 38, 38, 0.14)"));

  const declineSvg = (pillDom.declineButton as unknown as { children: Array<{ getAttribute: (k: string) => string | null }> }).children[0]!;
  const acceptSvg = (pillDom.acceptButton as unknown as { children: Array<{ getAttribute: (k: string) => string | null }> }).children[0]!;
  assert.equal(declineSvg.getAttribute("fill"), "currentColor");
  assert.equal(acceptSvg.getAttribute("fill"), "currentColor");
  assert.equal(declineSvg.getAttribute("width"), "14");
  assert.equal(acceptSvg.getAttribute("width"), "14");

  const bgSrc = readFileSync(new URL("./background.ts", import.meta.url), "utf8");
  const contentSrc = readFileSync(new URL("./content.ts", import.meta.url), "utf8");
  assert.ok(bgSrc.includes("ORB_DECLINE_CALL_MESSAGE"));
  assert.ok(contentSrc.includes("createOrbNotificationPillDom"));
  assert.ok(contentSrc.includes("ORB_DECLINE_CALL_MESSAGE"));
});

test("universal call island state validation and timer formatting stay strict", () => {
  // Anything malformed becomes null so the island simply hides.
  assert.equal(asCallIslandState(null), null);
  assert.equal(asCallIslandState(undefined), null);
  assert.equal(asCallIslandState("call"), null);
  assert.equal(asCallIslandState({}), null);
  assert.equal(asCallIslandState({ callId: "c1", phase: "incoming", peerHandle: "@dev" })?.phase, "incoming", "incoming rings stay on the orb across reload");
  // Guard: an incoming ring without a real peer identity is ghost material, never orb state.
  assert.equal(asCallIslandState({ callId: "c1", phase: "incoming" }), null, "identity-less incoming ring is rejected");
  assert.equal(asCallIslandState({ callId: "c1", phase: "incoming", peerName: "Fazer user" }), null, "defaulted Fazer user identity is rejected");
  assert.equal(asCallIslandState({ callId: "c1", phase: "incoming", peerHandle: "Fazer user" }), null, "handle literally defaulted to Fazer user is rejected");
  assert.equal(asCallIslandState({ callId: "c1", phase: "incoming", peerName: "Dev" })?.phase, "incoming", "a real display name alone is enough identity");
  assert.equal(asCallIslandState({ callId: "c1", phase: "connecting" })?.phase, "connecting", "post-accept phases are exempt so engaged calls upgrade normally");
  assert.equal(asCallIslandState({ callId: "c1", phase: "active", muted: "yes" })?.muted, false);

  const state = asCallIslandState({
    callId: "call-9",
    phase: "active",
    peerName: "Dev",
    peerHandle: "@dev",
    peerAvatar: "astro-bot",
    startedAtMs: 5_000,
    muted: true,
  });
  assert.deepEqual(state, {
    callId: "call-9",
    phase: "active",
    peerName: "Dev",
    peerHandle: "@dev",
    peerAvatar: "astro-bot",
    startedAtMs: 5_000,
    muted: true,
  });

  // Timer + status copy.
  assert.equal(formatCallIslandTimer(0), "00:00");
  assert.equal(formatCallIslandTimer(14_200), "00:14");
  assert.equal(formatCallIslandTimer(3_845_000), "1:04:05");
  assert.equal(callIslandStatusText({ phase: "incoming", startedAtMs: null }, 10_000), "Incoming call");
  assert.equal(callIslandStatusText({ phase: "connecting", startedAtMs: null }, 10_000), "Connecting...");
  assert.equal(callIslandStatusText({ phase: "outgoing", startedAtMs: null }, 10_000), "Calling...");
  assert.equal(callIslandStatusText({ phase: "active", startedAtMs: null }, 10_000), "Connecting...");
  assert.equal(callIslandStatusText({ phase: "active", startedAtMs: 9_000 }, 10_000), "00:01");
  assert.equal(ORB_CALL_MAX_DURATION_MS, 300_000);
  assert.equal(callIslandStatusText({ phase: "active", startedAtMs: 10_000 }, 280_000), "04:30 - 30s left");
  const micNeededIncoming = { phase: "incoming" as const, startedAtMs: null, micNeeded: true };
  const micNeededConnecting = { phase: "connecting" as const, startedAtMs: null, micNeeded: true };
  assert.equal(callIslandStatusText(micNeededIncoming, 10_000), "Incoming call");
  assert.equal(callIslandStatusText(micNeededConnecting, 10_000), "Connecting...");

  const rehydrationSnapshot = {
    version: 1 as const,
    callId: "call-rehydrated",
    peerHandle: "@dev",
    direction: "incoming",
    phase: "incoming",
    startedAt: null,
    updatedAt: 10_000,
    acceptWanted: false,
    micAccessNeeded: false,
    call: {
      id: "call-rehydrated",
      conversationId: "conv-1",
      status: "ringing",
      callerId: "caller",
      calleeId: "callee",
      callerKeyVersion: 1,
      calleeKeyVersion: 1,
    },
    peer: { id: "caller", name: "Dev", handle: "@dev", avatar: "astro-bot" },
  };
  const rehydrated = asCallRehydrationIslandState(rehydrationSnapshot, 11_000);
  assert.equal(rehydrated?.phase, "incoming");
  assert.equal(rehydrated?.peerHandle, "@dev");
  assert.equal(asCallRehydrationIslandState({ ...rehydrationSnapshot, callId: "bad" }, 11_000), null);
  // Ringing snapshots die at exactly 30s, measured from updatedAt when no server stamp exists.
  assert.equal(asCallRehydrationIslandState(rehydrationSnapshot, 10_000 + 30_000)?.callId, "call-rehydrated");
  assert.equal(asCallRehydrationIslandState(rehydrationSnapshot, 10_000 + 30_001), null);
  assert.equal(asCallRehydrationIslandState(rehydrationSnapshot, 11_000 + 45_001), null);
  const serverStamped = {
    ...rehydrationSnapshot,
    updatedAt: 34_000,
    call: { ...rehydrationSnapshot.call, createdAt: new Date(10_000).toISOString() },
  };
  // The server createdAt owns the 30s window even when updatedAt keeps refreshing on reloads.
  assert.equal(asCallRehydrationIslandState(serverStamped, 39_999)?.ringStartedAtMs, 10_000);
  assert.equal(asCallRehydrationIslandState(serverStamped, 40_001), null);
  // Guard: an incoming mirror snapshot without a real peer identity never becomes orb state,
  // while the same snapshot with a real handle still converts (upgrade path stays open).
  const ghostSnapshot = {
    ...rehydrationSnapshot,
    peerHandle: "",
    peer: { ...rehydrationSnapshot.peer, name: "Fazer user", handle: "" },
  };
  assert.equal(asCallRehydrationIslandState(ghostSnapshot, 11_000), null);
  assert.equal(
    asCallRehydrationIslandState({ ...ghostSnapshot, direction: "outgoing", phase: "outgoing" as const }, 11_000)?.phase,
    "outgoing",
    "outgoing rings are exempt from the incoming identity guard",
  );

  // Message guards.
  assert.ok(isCallStateMessage({ type: CALL_STATE_MESSAGE, state }));
  assert.ok(isCallStateMessage({ type: CALL_STATE_MESSAGE, state: null }));
  assert.ok(!isCallStateMessage({ type: CALL_STATE_MESSAGE, state: { bad: true } }));
  assert.ok(isCallActionMessage({ type: CALL_ACTION_MESSAGE, action: "TOGGLE_MUTE", callId: "c1" }));
  assert.ok(isCallActionMessage({ type: CALL_ACTION_MESSAGE, action: "END" }));
  assert.ok(!isCallActionMessage({ type: CALL_ACTION_MESSAGE, action: "PAUSE" }));
});

test("orb voice bars track remote audio level rather than the local mute flag", () => {
  assert.equal(orbVoiceBarHeight(null, 0), 3);
  assert.equal(orbVoiceBarHeight(0.001, 1), 3);
  assert.equal(orbVoiceBarHeight(0.5, 1), 10);
  assert.equal(orbVoiceBarHeight(0.5, 0), 9);
  assert.ok(orbVoiceBarHeight(0.5, 1) > orbVoiceBarHeight(0.01, 1));

  const { doc } = createFakeDomDocument();
  const dom = createOrbNotificationPillDom(doc, {});
  dom.renderCall({
    callId: "call-voice-bars",
    phase: "active",
    peerName: "Dev",
    peerHandle: "@dev",
    peerAvatar: null,
    startedAtMs: 90_000,
    muted: true,
    audioLevel: 0.5,
  }, 100_000);
  const dots = (collectNodes(dom.pill as never) as Array<{ className?: string; children: unknown[] }>).find(
    (node) => node.className === "notify-live-dots",
  );
  assert.ok(dots, "live dots container missing");
  assert.deepEqual(
    (dots.children as Array<{ style: { transform?: string } }>).map((bar) => bar.style.transform),
    ["scaleY(0.90)", "scaleY(1.00)", "scaleY(0.90)"],
  );

  dom.clearCall();
  assert.deepEqual(
    (dots.children as Array<{ style: { transform?: string } }>).map((bar) => bar.style.transform),
    ["", "", ""],
  );
});

test("orb pill morphs into live-call mode with handle, live timer, mute and solid red end controls", () => {
  const { doc } = createFakeDomDocument();
  let muted = 0;
  let ended = 0;
  let opened = 0;
  let declined = 0;
  let accepted = 0;
  const dom = createOrbNotificationPillDom(doc, {
    onOpen: () => (opened += 1),
    onMute: () => (muted += 1),
    onEndCall: () => (ended += 1),
    onDeclineCall: () => (declined += 1),
    onAcceptCall: () => (accepted += 1),
  });

  const live: CallIslandState = {
    callId: "call-live-1",
    phase: "active",
    peerName: "Dev",
    peerHandle: "@dev",
    peerAvatar: "astro-bot",
    startedAtMs: 86_000,
    muted: false,
  };

  // Active call at 00:14: the same pill element morphs into the live-call look.
  dom.renderCall(live, 100_000);
  assert.equal(dom.pill.dataset.mode, "live-call");
  assert.equal(dom.pill.dataset.phase, "active");
  assert.equal(dom.label.textContent, "@dev");
  assert.equal(dom.liveTime.textContent, "00:14");
  assert.equal(dom.liveTime.dataset.live, "");
  assert.equal(dom.muteButton.dataset.muted, undefined);
  assert.equal(dom.muteButton.getAttribute("aria-label"), "Mute");
  assert.equal(dom.declineButton.getAttribute("aria-label"), "End call");

  const allNodes = collectNodes(dom.pill as unknown as { tagName: string; getAttribute: (k: string) => string | null; children: unknown[] });
  // Zero remote fetches: avatars and the USDC logo are inline SVG, and the only IMG in the pill is
  // the pre-mounted non-USDC asset icon, which may only ever point at a packaged extension resource
  // (chrome-extension://, bundled bytes, no network) or carry no src at all - never http(s).
  assert.ok(
    allNodes.every((n) => {
      if (n.tagName !== "IMG") return true;
      const src = n.getAttribute("src");
      return !src || src.startsWith("chrome-extension://") || src.startsWith("moz-extension://");
    }),
    "pill visuals must never fetch remotely: inline SVG or packaged extension assets only",
  );

  // Muted state flips icon + aria.
  dom.renderCall({ ...live, muted: true }, 100_000);
  assert.equal(dom.muteButton.dataset.muted, "");
  assert.equal(dom.muteButton.getAttribute("aria-label"), "Unmute");
  assert.equal(dom.muteButton.getAttribute("aria-pressed"), "true");

  // Mute + End fire their own callbacks; pill body never navigates in live-call mode.
  (dom.muteButton as unknown as { dispatch: (t: string) => void }).dispatch("click");
  (dom.declineButton as unknown as { dispatch: (t: string) => void }).dispatch("click");
  (dom.pill as unknown as { dispatch: (t: string) => void }).dispatch("click");
  assert.equal(muted, 1);
  assert.equal(ended, 1);
  assert.equal(opened, 0, "live-call pill clicks must never open Fazer or steal the user away");
  assert.equal(declined, 0, "the red button ends the live call instead of declining");

  // Connecting state shows phase copy, not a timer, and keeps the same morphed pill.
  dom.renderCall({ ...live, phase: "connecting", startedAtMs: null }, 100_000);
  assert.equal(dom.pill.dataset.phase, "connecting");
  assert.equal(dom.liveTime.textContent, "Connecting...");
  assert.equal(dom.liveTime.dataset.live, undefined);

  // Rehydrated incoming rings keep working Accept and Decline controls instead of vanishing.
  dom.renderCall({ ...live, phase: "incoming", startedAtMs: null }, 100_000);
  assert.equal(dom.pill.dataset.phase, "incoming");
  assert.equal(dom.liveTime.textContent, "Incoming call");
  assert.equal(dom.declineButton.getAttribute("aria-label"), "Decline call");
  (dom.acceptButton as unknown as { dispatch: (t: string, e?: Record<string, unknown>) => void }).dispatch("keydown", { key: "Enter" });
  (dom.acceptButton as unknown as { dispatch: (t: string) => void }).dispatch("click");
  (dom.declineButton as unknown as { dispatch: (t: string) => void }).dispatch("click");
  assert.equal(accepted, 1);
  assert.equal(declined, 1);
  assert.equal(ended, 1, "incoming decline must not become an End action");
  assert.equal(opened, 0);

  // clearCall restores normal ringing notification rendering.
  dom.clearCall();
  assert.equal(dom.pill.dataset.mode, undefined);
  assert.equal(dom.pill.dataset.phase, undefined);
  assert.equal(dom.declineButton.getAttribute("aria-label"), "Decline call");

  // Live-call look: 999px radius, theme surface (never the banned inverted obsidian slab),
  // zero drop shadow, tabular timer, solid red end.
  assert.ok(NOTIFY_PILL_STYLE.includes('.notify-pill[data-mode="live-call"]'));
  assert.ok(!NOTIFY_PILL_STYLE.includes("#111318"), "the orb pill must never hardcode the obsidian slab again");
  assert.ok(!NOTIFY_PILL_STYLE.includes("#f4f5f7"), "live-call copy must follow the theme ink, never a white alpha");
  assert.ok(NOTIFY_PILL_STYLE.includes("box-shadow: none"));
  assert.ok(NOTIFY_PILL_STYLE.includes("border-radius: 999px"));
  assert.ok(NOTIFY_PILL_STYLE.includes("font-variant-numeric: tabular-nums"));
  assert.ok(NOTIFY_PILL_STYLE.includes("min-width: 38px"));
  assert.ok(NOTIFY_PILL_STYLE.includes("width: 220px; min-width: 220px;"));
  assert.ok(NOTIFY_PILL_STYLE.includes("min-width: 224px"));
  assert.ok(NOTIFY_PILL_STYLE.includes('@keyframes fazer-call-marquee'));
  assert.ok(NOTIFY_PILL_STYLE.includes('@keyframes fazer-call-shimmer'));
  assert.ok(NOTIFY_PILL_STYLE.includes('align-self: flex-start;'));
  assert.ok(NOTIFY_PILL_STYLE.includes('.notify-pill[data-mode="live-call"][data-phase="incoming"] .notify-live-status { display: none; }'));
  assert.ok(NOTIFY_PILL_STYLE.includes("transform-origin: bottom center"));
  assert.ok(NOTIFY_PILL_STYLE.includes("transition: transform 100ms linear, opacity 100ms linear"));
  assert.ok(!NOTIFY_PILL_STYLE.includes("transition: height 100ms linear"));
  assert.ok(NOTIFY_PILL_STYLE.includes(".notify-action-mute"));
  assert.ok(NOTIFY_PILL_STYLE.includes("notify-live-dots"));
  assert.ok(NOTIFY_PILL_STYLE.includes('.notify-pill[data-mode="live-call"][data-connected] .notify-action-mute { display: grid; }'));
  assert.ok(NOTIFY_PILL_STYLE.includes('.notify-pill[data-mode="live-call"] .notify-action-accept { display: none; }'));
  assert.ok(!NOTIFY_PILL_STYLE.includes("border-left"));

  // Unique SVG gradient IDs per pill instance: when multiple pills share one ShadowRoot
  // (hidden call row + visible toast rows), duplicate IDs resolve to the display:none row in
  // Chromium and render transparent/black avatars.
  const domA = createOrbNotificationPillDom(doc);
  const domB = createOrbNotificationPillDom(doc);
  const idsOf = (root: HTMLElement) =>
    collectNodes(root as unknown as { tagName: string; getAttribute: (k: string) => string | null; children: unknown[] })
      .map((n) => n.getAttribute("id"))
      .filter((id): id is string => Boolean(id && id.startsWith("fazer-orb-")));
  const idsA = idsOf(domA.pill);
  const idsB = idsOf(domB.pill);
  assert.equal(idsA.length, 2);
  assert.equal(idsB.length, 2);
  assert.ok(idsA.every((id) => !idsB.includes(id)), "sibling pills must never share SVG gradient IDs");
});

test("orb call pill controller morphs through connecting to active to ended and pauses notifications", () => {
  const renders: Array<{ state: CallIslandState; now: number }> = [];
  const timers: Array<() => void> = [];
  const timeoutFns: Array<{ fn: () => void; ms: number }> = [];
  const pauseLog: boolean[] = [];
  let clock = 50_000;
  let shown = 0;
  let hidden = 0;
  let cleared = 0;

  const controller = createOrbCallPillController({
    renderCall: (state, now) => renders.push({ state, now }),
    clearCall: () => (cleared += 1),
    showPill: () => (shown += 1),
    hidePill: () => (hidden += 1),
    setPaused: (paused) => pauseLog.push(paused),
    now: () => clock,
    setIntervalFn: (fn) => {
      timers.push(fn);
      return timers.length as unknown as ReturnType<typeof setInterval>;
    },
    clearIntervalFn: () => {
      timers.length = 0;
    },
    setTimeoutFn: (fn, ms) => {
      timeoutFns.push({ fn: fn as () => void, ms });
      return timeoutFns.length as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeoutFn: () => undefined,
  });

  const connecting: CallIslandState = {
    callId: "call-2",
    phase: "connecting",
    peerName: "Dev",
    peerHandle: "@dev",
    peerAvatar: null,
    startedAtMs: null,
    muted: false,
  };

  // Ringing accepted -> connecting: pill shows, notifications pause, tick starts.
  assert.equal(controller.isActive(), false);
  controller.update(connecting);
  assert.equal(controller.isActive(), true);
  assert.equal(shown, 1);
  assert.deepEqual(pauseLog, [true]);
  assert.equal(renders.length, 1);
  assert.equal(timers.length, 1);

  // Tick: re-renders with the current time so the timer advances across tab switches.
  clock = 51_000;
  timers[0]!();
  assert.equal(renders.length, 2);
  assert.equal(renders[1]!.now, 51_000);

  // Active with a server-stamped start time: same pill re-rendered in place.
  controller.update({ ...connecting, phase: "active", startedAtMs: 40_000 });
  assert.equal(shown, 2);
  assert.equal(renders.length, 3);
  assert.equal(renders[2]!.state.phase, "active");
  assert.deepEqual(pauseLog, [true], "no duplicate pause flips while the call is already live");

  // A terminal ringing/ended event for another call is ignored, then the matching call id
  // clears the live pill even if it had morphed past the transient ringing notification.
  controller.clearIfCall("other-call");
  assert.equal(controller.isActive(), true);
  controller.clearIfCall("call-2");
  assert.equal(controller.isActive(), true, "terminal state stays visible for a beat before teardown");
  assert.equal(renders.length, 4);
  assert.equal(renders[3]!.state.phase, "ended");
  assert.equal(renders[3]!.state.endedLabel, "Call ended");
  assert.equal(hidden, 0, "the ended hold does not vanish abruptly");
  timeoutFns[0]!.fn();
  assert.equal(timeoutFns[1]!.ms, 240);
  timeoutFns[1]!.fn();
  assert.equal(controller.isActive(), false);
  assert.equal(hidden, 1);
  assert.equal(cleared, 1);
  assert.equal(timers.length, 0);
  assert.deepEqual(pauseLog, [true, false]);

  // Idle null clears stay idempotent at the DOM level even when in-memory state is already empty.
  controller.update(null);
  assert.equal(hidden, 2);
  controller.teardown();
  assert.equal(renders.length, 4);
});

test("orb call pill render gate never paints an identity-less incoming ring", () => {
  const renders: CallIslandState[] = [];
  let shown = 0;
  let hidden = 0;
  const controller = createOrbCallPillController({
    renderCall: (state) => renders.push(state),
    clearCall: () => undefined,
    showPill: () => (shown += 1),
    hidePill: () => (hidden += 1),
    now: () => 100_000,
    setIntervalFn: (() => 1) as never,
    clearIntervalFn: () => undefined,
  });
  const ghost = (overrides: Partial<CallIslandState>): CallIslandState => ({
    callId: "ghost-render",
    phase: "incoming",
    peerName: "",
    peerHandle: "",
    peerAvatar: null,
    startedAtMs: null,
    muted: false,
    ...overrides,
  });
  controller.update(ghost({}));
  controller.update(ghost({ peerName: "Fazer user" }));
  controller.update(ghost({ peerHandle: "Fazer user" }));
  assert.equal(renders.length, 0, "identity-less incoming rings must never reach the renderer");
  assert.equal(shown, 0, "identity-less incoming rings must never show the pill");
  assert.ok(hidden >= 1, "the gate clears any stale pill DOM instead");
  // Post-accept phases stay exempt. A real incoming identity for the same call no longer
  // downgrades that engaged state, while a genuinely different call still renders normally.
  controller.update(ghost({ phase: "connecting" }));
  controller.update(ghost({ peerHandle: "@dev" }));
  controller.update({ ...ghost({ peerName: "Dev" }), callId: "real-render" });
  assert.equal(renders.length, 2);
  assert.equal(shown, 2);
  controller.teardown();
});

test("no separate top-center bar mounts on external sites and accept never steals focus", () => {
  const contentSrc = readFileSync(new URL("./content.ts", import.meta.url), "utf8");
  // The universal top-center Dynamic Island module is gone from the content script:
  // the floating orb's own pill morphs into the live call pill instead.
  assert.ok(!contentSrc.includes("createCallIslandDom"), "content script must not mount the top-center island DOM");
  assert.ok(!contentSrc.includes("createCallIslandController"), "content script must not run the top-center island controller");
  assert.ok(!contentSrc.includes("CALL_ISLAND_STYLE"), "content script must not inject top-center island styles");
  assert.ok(!contentSrc.includes("top: 12px"), "no fixed top-center positioning may ship in the content script");
  assert.ok(contentSrc.includes("createOrbCallPillController"));
  assert.ok(contentSrc.includes("renderCall"));
  assert.ok(contentSrc.includes("revealPortal"));
  assert.ok(contentSrc.includes("orbCallPill.clearIfCall"));

  const bgSrc = readFileSync(new URL("./background.ts", import.meta.url), "utf8");
  // The offscreen fallback opens no tab at all; the accept path never activates or focuses anything.
  const acceptStart = bgSrc.indexOf("acceptCallSilently");
  const acceptEnd = bgSrc.indexOf("chrome.runtime.onMessage.addListener");
  const acceptBody = acceptStart >= 0 && acceptEnd > acceptStart ? bgSrc.slice(acceptStart, acceptEnd) : "";
  assert.ok(acceptBody.length > 0, "acceptCallSilently must exist");
  assert.ok(acceptBody.includes("OFFSCREEN_START_CALL_MESSAGE"), "the fallback uses the extension offscreen document");
  assert.ok(!acceptBody.includes("chrome.tabs.create"), "silent accept must never create a fallback tab");
  assert.ok(!acceptBody.includes("tabs.update"), "silent accept must never activate the Fazer tab");
  assert.ok(!acceptBody.includes("windows.update"), "silent accept must never focus the Fazer window");
});


test("notification watcher silently seeds first hydration, ledgers ids, and never replays stale rows", async () => {
  const nowMs = Date.parse("2026-11-29T12:00:00.000Z");
  let state: OrbNotifyStorageState = { ...DEFAULT_ORB_NOTIFY_STATE };
  const oldItem = { ...sampleItem("old-1", "Received 8.00 USDC"), createdAt: new Date(nowMs - 120_000).toISOString() };
  const baselineFresh = { ...sampleItem("baseline-fresh", "Received 9.00 USDC"), createdAt: new Date(nowMs - 10_000).toISOString() };
  const deltaFresh = { ...sampleItem("delta-fresh", "Received 10.00 USDC"), createdAt: new Date(nowMs - 5_000).toISOString() };
  const responses = [
    { items: [oldItem, baselineFresh], cursor: "cur-baseline" },
    { items: [deltaFresh], cursor: "cur-delta" },
    { items: [deltaFresh], cursor: "cur-delta" },
  ];
  const delivered: OrbNotifyMessage[] = [];
  const watcher = createBackgroundNotificationWatcher({
    webOrigin: "https://fazer.pro",
    getIdleState: async () => "active",
    getState: async () => state,
    setState: async (next) => {
      state = next;
    },
    fetchFn: (async () => {
      const next = responses.shift() ?? { items: [], cursor: "cur-end" };
      return new Response(JSON.stringify(next), { status: 200 });
    }) as typeof fetch,
    getActiveTabId: async () => 9,
    sendToTab: async (_tabId, msg) => {
      delivered.push(msg);
      return true;
    },
    now: () => nowMs,
  });

  assert.deepEqual(await watcher.poll({ force: true }), { polled: true, delivered: 0, status: 200 });
  assert.equal(delivered.length, 0, "initial hydration must never replay rows as live alerts");
  assert.equal(state.baselineHydrated, true);
  assert.ok(state.seenIds.includes(`old-1:${oldItem.createdAt}`));
  assert.ok(state.seenIds.includes(`baseline-fresh:${baselineFresh.createdAt}`));

  assert.deepEqual(await watcher.poll({ force: true }), { polled: true, delivered: 1, status: 200 });
  assert.deepEqual(delivered.map((msg) => msg.items.map((item) => item.id)), [["delta-fresh"]]);
  assert.ok(state.seenIds.includes(`delta-fresh:${deltaFresh.createdAt}`));

  assert.deepEqual(await watcher.poll({ force: true }), { polled: true, delivered: 0, status: 200 });
  assert.equal(delivered.length, 1, "the persistent occurrence ledger blocks reconnect/reload replay");
});

test("notification freshness cutoff is 90s generally and 45s for incoming calls", async () => {
  const nowMs = Date.parse("2026-11-29T12:00:00.000Z");
  const stalePayment = { ...sampleItem("stale-payment"), createdAt: new Date(nowMs - 90_001).toISOString() };
  const freshPayment = { ...sampleItem("fresh-payment"), createdAt: new Date(nowMs - 89_999).toISOString() };
  const staleCall: OrbNotificationItem = {
    ...sampleItem("incoming-call:stale"),
    category: "call",
    title: "Incoming call",
    summary: "Incoming call from @dev",
    createdAt: new Date(nowMs - 45_001).toISOString(),
  };
  const freshCall: OrbNotificationItem = {
    ...staleCall,
    id: "incoming-call:fresh",
    createdAt: new Date(nowMs - 44_999).toISOString(),
  };
  assert.equal(isOrbNotificationLiveFresh(stalePayment, nowMs), false);
  assert.equal(isOrbNotificationLiveFresh(freshPayment, nowMs), true);
  assert.equal(isOrbNotificationLiveFresh(staleCall, nowMs), false);
  assert.equal(isOrbNotificationLiveFresh(freshCall, nowMs), true);

  let state: OrbNotifyStorageState = { ...DEFAULT_ORB_NOTIFY_STATE, baselineHydrated: true };
  const delivered: OrbNotifyMessage[] = [];
  const watcher = createBackgroundNotificationWatcher({
    webOrigin: "https://fazer.pro",
    getIdleState: async () => "active",
    getState: async () => state,
    setState: async (next) => {
      state = next;
    },
    fetchFn: (async () => new Response(JSON.stringify({ items: [stalePayment, staleCall], cursor: "cur-stale" }), { status: 200 })) as typeof fetch,
    getActiveTabId: async () => 9,
    sendToTab: async (_tabId, msg) => {
      delivered.push(msg);
      return true;
    },
    now: () => nowMs,
  });
  assert.deepEqual(await watcher.poll({ force: true }), { polled: true, delivered: 0, status: 200 });
  assert.equal(delivered.length, 0);
  assert.ok(state.seenIds.includes(`stale-payment:${stalePayment.createdAt}`));
  assert.ok(state.seenIds.includes(`incoming-call:stale:${staleCall.createdAt}`));
});

test("orb call pill has an independent 45s ringing TTL and terminal clears stay idempotent", () => {
  let clock = 100_000;
  const timers: Array<() => void> = [];
  const timeoutFns: Array<{ fn: () => void; ms: number }> = [];
  let hidden = 0;
  let cleared = 0;
  const controller = createOrbCallPillController({
    renderCall: () => {},
    clearCall: () => {
      cleared += 1;
    },
    showPill: () => {},
    hidePill: () => {
      hidden += 1;
    },
    setPaused: () => {},
    now: () => clock,
    setIntervalFn: (fn) => {
      timers.push(fn as () => void);
      return timers.length as unknown as ReturnType<typeof setInterval>;
    },
    clearIntervalFn: () => {},
    setTimeoutFn: (fn, ms) => {
      timeoutFns.push({ fn: fn as () => void, ms });
      return timeoutFns.length as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeoutFn: () => undefined,
  });
  const incoming: CallIslandState = {
    callId: "ttl-call",
    phase: "incoming",
    peerName: "@dev",
    peerHandle: "@dev",
    peerAvatar: null,
    startedAtMs: null,
    muted: false,
  };
  controller.update(incoming);
  assert.equal(controller.isActive(), true);
  clock += 44_999;
  timers[0]!();
  assert.equal(controller.isActive(), true);
  clock += 1;
  timers[0]!();
  assert.equal(controller.isActive(), true, "ring expiry morphs into a short ended state instead of popping away");
  assert.equal(hidden, 0);
  assert.equal(cleared, 0);
  timeoutFns[0]!.fn();
  timeoutFns[1]!.fn();
  assert.equal(controller.isActive(), false);
  assert.equal(hidden, 1);
  assert.equal(cleared, 1);
  controller.update(null);
  assert.equal(hidden, 2, "terminal null must clear stale DOM even when memory is already empty");
});

test("orb call pill auto-ends an active call at five minutes", () => {
  let clock = 100_000;
  const timers: Array<() => void> = [];
  const timeoutFns: Array<{ fn: () => void; ms: number }> = [];
  const renders: CallIslandState[] = [];
  const controller = createOrbCallPillController({
    renderCall: (state) => renders.push(state),
    clearCall: () => undefined,
    showPill: () => undefined,
    hidePill: () => undefined,
    setPaused: () => undefined,
    now: () => clock,
    setIntervalFn: (fn) => {
      timers.push(fn as () => void);
      return timers.length as unknown as ReturnType<typeof setInterval>;
    },
    clearIntervalFn: () => undefined,
    setTimeoutFn: (fn, ms) => {
      timeoutFns.push({ fn: fn as () => void, ms });
      return timeoutFns.length as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeoutFn: () => undefined,
  });
  const active: CallIslandState = {
    callId: "max-duration-call",
    phase: "active",
    peerName: "Dev",
    peerHandle: "@dev",
    peerAvatar: null,
    startedAtMs: 100_000,
    muted: false,
  };
  controller.update(active);
  clock += 299_999;
  timers[0]!();
  assert.equal(renders.at(-1)?.phase, "active");
  clock += 1;
  timers[0]!();
  assert.equal(renders.at(-1)?.phase, "ended");
  assert.equal(renders.at(-1)?.endedLabel, "Call ended");
  timeoutFns[0]!.fn();
  timeoutFns[1]!.fn();
  assert.equal(controller.isActive(), false);
});

test("background worker clears worker/session call state on server terminal transition and enforces ring TTL", () => {
  const bg = readFileSync(new URL("./background.ts", import.meta.url), "utf8");
  assert.ok(bg.includes("clearActiveCallStateEverywhere()"), "terminal transitions must clear worker state");
  assert.ok(bg.includes("chrome.storage.session"), "terminal clearing persists the tombstone");
  assert.ok(bg.includes('reason === "ringing-ended"'), "ringing end is distinguished from terminal liveCallId loss");
  assert.ok(bg.includes("matchingPostRingState"), "silent Accept connecting/active state survives the ringing-to-accepted poll transition");
  assert.ok(bg.includes("matchingPostRingState ? { preserveLiveCall: true } : undefined"), "accepted connecting calls use ring-only dismissal instead of live-call clearing");
  assert.ok(bg.includes("Date.now() - activeCallRingStartedAt < ORB_CALL_RING_MS"));
  assert.ok(bg.includes("activeCallRingStartedAt = stored.ringStartedAt"), "late state queries must restore the original ring start, not restart the TTL");
  assert.ok(bg.includes("fallbackUpdatedAt > endedAt"), "newer rings still beat older terminal tombstones");
});

test("idle polling is fully open-only: no alarm, no idle timer, push wakeups stay wired", () => {
  assert.equal(ORB_IDLE_MIN_INTERVAL_MS, 300_000, "the shared idle cadence constant stays exported");
  assert.equal(ORB_POLL_INTERVAL_MINUTES, 5, "the legacy alarm-period constant stays exported");
  assert.ok(ORB_ACTIVE_INTERVAL_MS <= 4_000, "the live-call fast path stays responsive at 2-4 seconds");

  const bg = readFileSync(new URL("./background.ts", import.meta.url), "utf8");

  assert.equal(bg.includes("}, ORB_ACTIVE_INTERVAL_MS)"), false, "the hot 4s idle setInterval must never return");
  assert.equal(/setInterval([^)]*ORB_ACTIVE_INTERVAL_MS)/.test(bg), false, "no fixed interval may drive network polling at the active cadence");
  assert.ok(!bg.includes("chrome.alarms.create"), "the 5 minute alarm is gone: nothing polls while the UI is closed");
  assert.ok(bg.includes("chrome.alarms?.clear(ORB_POLL_ALARM)"), "alarms persisted by older builds are removed");
  assert.ok(!bg.includes("lastIdlePollAt"), "no idle poll bookkeeping remains");

  const scheduleStart = bg.indexOf("function schedulePollLoop()");
  const scheduleEnd = bg.indexOf("function kickPollLoop()", scheduleStart);
  const scheduleBody = scheduleStart >= 0 && scheduleEnd > scheduleStart ? bg.slice(scheduleStart, scheduleEnd) : "";
  assert.ok(scheduleBody.length > 0, "the live-call poll scheduler exists");
  assert.ok(scheduleBody.includes("if (!liveCallFastPathActive()) return;"), "idle state schedules no recursive timeout at all");
  assert.equal(scheduleBody.includes("ORB_IDLE_LOOP_WAKE_MS"), false, "no cheap idle wake timer remains in the scheduler");
  assert.ok(scheduleBody.includes("activeCallPoller.intervalMs()"), "the only recursive timeout is the live-call fast cadence");

  assert.ok(bg.includes('self.addEventListener("push"'), "the MV3 worker registers a top-level push listener");
  assert.ok(bg.includes('self.addEventListener("notificationclick"'), "the MV3 worker registers a top-level notification click listener");
  assert.ok(bg.includes("handleExtensionPushPayload"), "push payloads route through the pure push handler");
  assert.ok(bg.includes("handleIncomingCallPush"), "incoming calls wake the active-call poller immediately");
  const incomingPushSection = bg.slice(bg.indexOf("async function handleIncomingCallPush"), bg.indexOf("async function hasFocusedFazerTab"));
  assert.ok(incomingPushSection.includes("applyPublishedCallState"), "incoming call push seeds activeCallState immediately");
  assert.ok(incomingPushSection.includes("hasRealOrbPeerIdentity"), "incoming call push guards peer identity before seeding");

  const acceptSection = bg.slice(bg.indexOf("type === ORB_ACCEPT_CALL_MESSAGE"), bg.indexOf("type === ORB_DECLINE_CALL_MESSAGE"));
  assert.ok(acceptSection.includes("await initialCallStateReady;"), "orb accept waits for hydrated call state");
  const declineSection = bg.slice(bg.indexOf("type === ORB_DECLINE_CALL_MESSAGE"), bg.indexOf("type === ORB_DECLINE_CALL_MESSAGE") + 1200);
  assert.ok(declineSection.includes("await initialCallStateReady;"), "orb decline waits for hydrated call state");
  assert.ok(bg.includes("CALL_PUSH_DISCOVERY_MS"), "an incoming call push kicks the bounded 2-4 second discovery loop");
  assert.ok(bg.includes("Date.now() < callPushDiscoveryUntil"), "the discovery loop overrides idle state even before the first server snapshot lands");
  assert.ok(bg.includes("showPushFallbackNotification"), "userVisibleOnly pushes always have an OS notification fallback");
  assert.ok(bg.includes("ensureStoredExtensionPush"), "extension sync maintains the Web Push subscription");
  assert.ok(bg.includes("EXTENSION_PUSH_VAPID_KEY"), "the public VAPID key is cached so a failed first subscribe retries without polling the server");
  assert.ok(bg.includes("ensureStoredExtensionPushWhenUnlocked"), "startup and alarm wakes repair a missing push subscription while signed in and unlocked");
});

test('idle polling pauses without any X or Fazer tab open, and a live call overrides that pause', () => {
  const bg = readFileSync(new URL('./background.ts', import.meta.url), 'utf8');
  const policy = readFileSync(new URL('./orb-policy.ts', import.meta.url), 'utf8');

  // The worker queries tabs like findFazerTabIds does, caches presence briefly, and refreshes on tab events.
  assert.ok(bg.includes('anyPollingRelevantTab'), 'tab presence is classified through the shared pure predicate');
  assert.ok(bg.includes('chrome.tabs.query({})'), 'tab presence is computed from chrome.tabs like the existing tab lookups');
  assert.ok(bg.includes('ORB_TAB_PRESENCE_CACHE_MS'), 'presence is cached instead of queried on every poll tick');
  assert.ok(bg.includes('chrome.tabs?.onCreated.addListener'), 'tab creation refreshes presence');
  assert.ok(bg.includes('chrome.tabs?.onUpdated.addListener'), 'tab navigation refreshes presence');

  // The pause gate threads tab presence and the live-call override through the pure predicate.
  assert.ok(bg.includes('shouldPauseIdlePolling'), 'polling decisions use the extended idle gate');
  assert.ok(bg.includes('hasLiveCall: liveCallFastPathActive()'), 'a ringing or connected call overrides the tab-presence pause');
  assert.ok(policy.includes('x.com') && policy.includes('twitter.com') && policy.includes('fazer.pro'), 'the relevant-host set covers X, Twitter, and fazer.pro');
});

test("orb call pill monotonic guard ignores stale rings but renders actionable errors", () => {
  const renders: CallIslandState[] = [];
  const controller = createOrbCallPillController({
    renderCall: (state) => renders.push(state),
    clearCall: () => undefined,
    showPill: () => undefined,
    hidePill: () => undefined,
    now: () => 100_000,
    setIntervalFn: (() => 1) as never,
    clearIntervalFn: () => undefined,
  });
  const base: CallIslandState = {
    callId: "guard-call",
    phase: "encrypting",
    peerName: "Dev",
    peerHandle: "@dev",
    peerAvatar: null,
    startedAtMs: null,
    muted: false,
  };
  controller.update(base);
  controller.update({ ...base, phase: "incoming" });
  assert.equal(renders.length, 1, "a stale ringing snapshot cannot downgrade encrypting");
  controller.update({ ...base, phase: "incoming", errorLabel: "Microphone permission required" });
  assert.equal(renders.length, 2, "explicit actionable failure copy is the one allowed recovery");
  assert.equal(renders.at(-1)?.errorLabel, "Microphone permission required");
  assert.equal(callIslandStatusText(renders.at(-1)!, 100_000), "Microphone permission required");
  assert.equal(callIslandStatusText({ ...base, phase: "incoming", errorLabel: "Unlock chat to answer" }, 100_000), "Unlock chat to answer");
  assert.equal(callIslandStatusText({ ...base, phase: "incoming", errorLabel: "Connection failed" }, 100_000), "Connection failed");
  controller.teardown();
});

test("notification watcher backs off on a locked-session 423 without touching sign-in state", async () => {
  const nowMs = Date.parse("2026-11-29T12:00:00.000Z");
  let state: OrbNotifyStorageState = { ...DEFAULT_ORB_NOTIFY_STATE };
  let fetches = 0;
  const watcher = createBackgroundNotificationWatcher({
    webOrigin: "https://fazer.pro",
    getIdleState: async () => "active",
    getState: async () => state,
    setState: async (next) => {
      state = next;
    },
    fetchFn: (async () => {
      fetches += 1;
      return new Response(JSON.stringify({ error: "locked" }), { status: 423 });
    }) as typeof fetch,
    getActiveTabId: async () => 9,
    sendToTab: async () => true,
    now: () => nowMs,
  });

  assert.deepEqual(await watcher.poll({ force: true }), { polled: true, delivered: 0, reason: "unauthorized", status: 423 });
  assert.equal(fetches, 1);
  // Inside the auth backoff a routine poll never reaches the network.
  assert.deepEqual(await watcher.poll({ throttled: true }), { polled: false, delivered: 0, reason: "auth_backoff" });
  assert.equal(fetches, 1);
});

test("forced orb polls are refused while the unified App Lock state says locked", () => {
  const bg = readFileSync(new URL('./background.ts', import.meta.url), 'utf8');
  const handler = bg.slice(bg.indexOf('type === ORB_POLL_NOW_MESSAGE'), bg.indexOf('type === ORB_POLL_NOW_MESSAGE') + 1200);
  assert.ok(handler.includes('unifiedState.appLock.locked'), 'the ORB_POLL_NOW handler must short-circuit while locked');
  assert.ok(handler.indexOf('unifiedState.appLock.locked') < handler.indexOf('orbWatcher'), 'the lock check must run before any watcher poll');
});

test("orb summaries keep stock and non-USDC asset symbols", () => {
  assert.equal(
    formatOrbSummary({
      title: "MCD Received",
      body: "Received 2.5 MCD on Base.",
      summary: "",
      assetSymbol: "MCD",
    }),
    "2.5 MCD received on Base",
  );
  assert.equal(
    formatOrbSummary({
      title: "Payment Claimed",
      body: "@recipient claimed 1.25 NFLX on X.",
      summary: "",
    }),
    "@recipient claimed your 1.25 NFLX",
  );
  const presentation = describeOrbPillPresentation("2.5 MCD received on Base", {
    title: "MCD Received",
    body: "Received 2.5 MCD on Base.",
    assetSymbol: "MCD",
  });
  assert.notEqual(presentation.visualKind, "usdc");
});

test("host-page-visible elements never expose peer identity or call actions", () => {
  // The orb's internals are protected by closed shadow roots, but attributes on the HOST element
  // are readable by any page script: peer handle/name and the call action list must only ever
  // live inside the shadow tree (the pill). data-call (ring pulse) and cosmetic flags are fine.
  const contentSrc = readFileSync(new URL("./content.ts", import.meta.url), "utf8");
  assert.ok(!contentSrc.includes("dataset.callPeer"), "host element must not carry callPeer");
  assert.ok(!contentSrc.includes("dataset.callActions"), "host element must not carry callActions");
  assert.ok(!contentSrc.includes("dataset.callPhase"), "host element must not carry callPhase");

  // Peer/action state rendered on the pill inside the closed shadow is allowed and cleared.
  const { doc } = createFakeDomDocument();
  const dom = createOrbNotificationPillDom(doc, {});
  dom.renderCall({ callId: "c1", phase: "incoming", peerName: "Dev", peerHandle: "@dev", peerAvatar: "", startedAtMs: null, muted: false }, 1000);
  assert.equal(dom.pill.dataset.callPeer, "@dev");
  assert.equal(dom.pill.dataset.callActions, "accept,decline");
  dom.clearCall();
  assert.equal(dom.pill.dataset.callPeer, undefined);
  assert.equal(dom.pill.dataset.callActions, undefined);
});

test("notification polls are mode-scoped and a mode switch drops the stale cursor/etag", async () => {
  let mode: "mainnet" | "testnet" = "mainnet";
  let state: OrbNotifyStorageState = {
    ...DEFAULT_ORB_NOTIFY_STATE,
    cursor: "main-cursor",
    etag: 'W/"main"',
    baselineHydrated: true,
  };
  const seen: { url: string; headers?: HeadersInit }[] = [];

  const watcher = createBackgroundNotificationWatcher({
    webOrigin: "https://fazer.pro",
    getIdleState: async () => "active",
    getState: async () => state,
    setState: async (next) => {
      state = next;
    },
    getNetworkMode: () => mode,
    fetchFn: (async (url: string | URL, init?: RequestInit) => {
      seen.push({ url: String(url), headers: init?.headers });
      return new Response(JSON.stringify({ items: [], cursor: "next" }), {
        status: 200,
        headers: { etag: 'W/"next"' },
      });
    }) as typeof fetch,
    getActiveTabId: async () => null,
    sendToTab: async () => { },
    now: () => Date.now(),
  });

  await watcher.poll({ force: true });
  const mainPoll = seen[0]!;
  assert.ok(mainPoll.url.includes("networkMode=mainnet"));
  assert.ok(mainPoll.url.includes("since=main-cursor"));
  assert.deepEqual((mainPoll.headers as Record<string, string>)["x-fazer-network-mode"], "mainnet");
  assert.equal(state.cursor, "next");

  // Same mode: cursor and etag keep flowing.
  await watcher.poll({ force: true });
  assert.ok(seen[1]!.url.includes("since=next"));

  // The flip drops the mainnet cursor/etag: the testnet poll reseeds a fresh baseline.
  mode = "testnet";
  await watcher.poll({ force: true });
  const testPoll = seen[2]!;
  assert.ok(testPoll.url.includes("networkMode=testnet"));
  assert.ok(!testPoll.url.includes("since="));
  assert.deepEqual((testPoll.headers as Record<string, string>)["x-fazer-network-mode"], "testnet");
});

test("push-sourced deposit item preserves assetSymbol and chain for orb pill parity", () => {
  const presentation = describeOrbPillPresentation("+10 USDC received on Base", {
    id: "notif-1",
    type: "payment",
    category: "payment",
    title: "Deposit Received",
    body: "+10 USDC received on Base",
    summary: "+10 USDC received on Base",
    createdAt: new Date().toISOString(),
    url: "/activity",
    assetSymbol: "USDC",
    chain: "Base",
  });
  assert.equal(presentation.visualKind, "usdc");
  assert.equal(presentation.chainBadge, "Base");
  assert.equal(presentation.assetSymbol, "USDC");
});

test("all default Manage Assets tokens and stocks resolve exact orb icons", () => {
  const nonUsdcDefaults = [
    "ETH",
    "GOOGL",
    "AMZN",
    "AMD",
    "ANT",
    "AAPL",
    "CRCL",
    "MCD",
    "META",
    "MSFT",
    "NFLX",
    "NVDA",
    "ORCL",
    "PLTR",
    "SNDK",
    "NOW",
    "SPCX",
    "MSTR",
    "TSLA",
  ];
  for (const ticker of nonUsdcDefaults) {
    assert.ok(orbTokenIconDataUri(ticker), `missing bundled orb icon for ${ticker}`);
    const p = describeOrbPillPresentation(`+1 ${ticker} received on Base`, {
      id: `dep-${ticker}`,
      type: "payment",
      category: "payment",
      title: `${ticker} Received`,
      body: `+1 ${ticker} received on Base`,
      summary: `+1 ${ticker} received on Base`,
      createdAt: new Date().toISOString(),
      url: "/activity",
      assetSymbol: ticker,
      chain: "Base",
    });
    assert.equal(p.visualKind, "asset", `${ticker} should render asset logo`);
    assert.equal(p.chainBadge, "Base", `${ticker} should show Base chain badge`);
  }
});

test("unbundled stock deposit falls back to circular Fazer logo with Base badge", () => {
  const p = describeOrbPillPresentation("+2.5 RKT received on Base", {
    id: "dep-rkt",
    type: "payment",
    category: "payment",
    title: "RKT Received",
    body: "+2.5 RKT received on Base",
    summary: "+2.5 RKT received on Base",
    createdAt: new Date().toISOString(),
    url: "/activity",
    assetSymbol: "RKT",
    chain: "Base",
  });
  assert.equal(p.visualKind, "fazer");
  assert.equal(p.chainBadge, "Base");
  assert.equal(p.assetSymbol, "RKT");
});
