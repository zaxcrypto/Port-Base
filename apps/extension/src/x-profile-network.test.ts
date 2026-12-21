import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { asXProfilePayload, isXProfileFetchMessage, X_PROFILE_FETCH_MESSAGE } from "./x-profile-shared.ts";
import { createXProfileService, xProfileEndpointUrl } from "./x-profile-service.ts";

const widgetSrc = readFileSync(new URL("./x-profile-widget.ts", import.meta.url), "utf8");
const contentSrc = readFileSync(new URL("./content.ts", import.meta.url), "utf8");
const backgroundSrc = readFileSync(new URL("./background.ts", import.meta.url), "utf8");

const PAYLOAD = {
  connected: true,
  addresses: { baseMainnet: "0x2dF9C51d9909Faa8b3e33fc1508ea316a1417FF4", arcTestnet: null },
  isPrivate: false,
  pendingCount: 0,
  pendingItems: [],
};

test("xProfileEndpointUrl carries the network mode and defaults to mainnet", () => {
  const main = new URL(xProfileEndpointUrl("https://fazer.pro", "alice"));
  assert.equal(main.searchParams.get("networkMode"), "mainnet");
  const test = new URL(xProfileEndpointUrl("https://fazer.pro", "alice", null, "testnet"));
  assert.equal(test.searchParams.get("networkMode"), "testnet");
  assert.equal(test.searchParams.get("handle"), "alice");
});

test("isXProfileFetchMessage validates networkMode and rejects bad values", () => {
  assert.equal(isXProfileFetchMessage({ type: X_PROFILE_FETCH_MESSAGE, handle: "alice", networkMode: "testnet" }), true);
  assert.equal(isXProfileFetchMessage({ type: X_PROFILE_FETCH_MESSAGE, handle: "alice" }), true);
  assert.equal(isXProfileFetchMessage({ type: X_PROFILE_FETCH_MESSAGE, handle: "alice", networkMode: "devnet" }), false);
  assert.equal(isXProfileFetchMessage({ type: X_PROFILE_FETCH_MESSAGE, handle: "alice", networkMode: 1 }), false);
});

test("asXProfilePayload defaults a missing networkMode to mainnet", () => {
  const payload = asXProfilePayload(PAYLOAD);
  assert.equal(payload?.networkMode, "mainnet");
  const testnet = asXProfilePayload({ ...PAYLOAD, networkMode: "testnet" });
  assert.equal(testnet?.networkMode, "testnet");
});

function serviceHarness() {
  const calls: { handle: string; xUserId: string | null; networkMode: string }[] = [];
  const service = createXProfileService({
    fetcher: async (handle, xUserId, networkMode) => {
      calls.push({ handle, xUserId, networkMode });
      return { status: 200, body: { ...PAYLOAD, networkMode } };
    },
    readSession: async () => undefined,
    writeSession: async () => undefined,
    now: () => 1_000,
  });
  return { service, calls };
}

test("mainnet and testnet cache entries never satisfy each other", async () => {
  const { service, calls } = serviceHarness();
  const main = await service.get("alice", null, "mainnet");
  const test = await service.get("alice", null, "testnet");
  assert.equal(main.cached, false);
  assert.equal(test.cached, false, "testnet must fetch its own payload");
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map((c) => c.networkMode), ["mainnet", "testnet"]);
  const again = await service.get("alice", null, "testnet");
  assert.equal(again.cached, true, "same mode hits the scoped cache");
  assert.equal(calls.length, 2);
});

test("the widget fetches under the extension mode and re-renders on setNetworkMode", () => {
  assert.ok(widgetSrc.includes("let networkMode: XProfileNetworkMode = deps.getNetworkMode?.()"));
  assert.ok(widgetSrc.includes("deps.sendRequest(next, xUserId, modeAtStart, force)"));
  assert.ok(widgetSrc.includes("setNetworkMode(mode: XProfileNetworkMode)"));
  assert.ok(widgetSrc.includes('if (next === networkMode) return;'));
  // Chain badge + Testnet pill wiring.
  assert.ok(widgetSrc.includes("badgedTokenEl(item, 28, \"token\")"));
  assert.ok(widgetSrc.includes("badgedTokenEl(item, 24, \"chip\")"));
  assert.ok(widgetSrc.includes('badge.src = networkMode === "testnet" ? ARC_CHAIN_ICON_URI : BASE_CHAIN_ICON_URI'));
  assert.ok(widgetSrc.includes('networkMode === "testnet" && ') || widgetSrc.includes('networkMode === "testnet") head.append(modePill'));
  assert.ok(!widgetSrc.includes('headButton.append(modePill'));
  assert.ok(widgetSrc.includes(".chain-badge {"));
});

test("the content script and worker thread the network mode end to end", () => {
  assert.ok(contentSrc.includes("getNetworkMode: () => sync.networkMode"));
  assert.ok(contentSrc.includes("xProfileWidget?.setNetworkMode(sync.networkMode)"));
  assert.ok(contentSrc.includes("xProfileFetchMessage(handle, xUserId, networkMode, force)"));
  assert.ok(backgroundSrc.includes("message.networkMode ?? unifiedState.networkMode"));
  assert.ok(backgroundSrc.includes("xProfileEndpointUrl(WEB_ORIGIN, handle, xUserId, networkMode)"));
});

test("invalidate() drops memory and session so the next get() refetches", async () => {
  const calls: string[] = [];
  const session = new Map<string, unknown>();
  const service = createXProfileService({
    fetcher: async (_handle, _id, networkMode) => {
      calls.push(networkMode);
      return { status: 200, body: { ...PAYLOAD, networkMode } };
    },
    readSession: async (key) => session.get(key),
    writeSession: async (key, value) => {
      session.set(key, value);
    },
    listSessionKeys: async () => [...session.keys()],
    removeSession: async (keys) => {
      for (const key of keys) session.delete(key);
    },
    now: () => 1_000,
  });
  await service.get("alice", null, "mainnet");
  assert.equal(calls.length, 1);
  const cached = await service.get("alice", null, "mainnet");
  assert.equal(cached.cached, true);
  await service.invalidate({ handle: "alice", networkMode: "mainnet" });
  const fresh = await service.get("alice", null, "mainnet");
  assert.equal(fresh.cached, false, "invalidated entries must hit the network");
  assert.equal(calls.length, 2);
});

test("invalidate() with no filters clears every cached profile", async () => {
  const calls: string[] = [];
  const service = createXProfileService({
    fetcher: async (handle) => {
      calls.push(handle);
      return { status: 200, body: PAYLOAD };
    },
    readSession: async () => undefined,
    writeSession: async () => undefined,
    now: () => 1_000,
  });
  await service.get("alice", null, "mainnet");
  await service.get("bob", null, "testnet");
  await service.invalidate();
  await service.get("alice", null, "mainnet");
  await service.get("bob", null, "testnet");
  assert.equal(calls.length, 4);
});

test("get(..., { force: true }) bypasses a fresh cache and overwrites it", async () => {
  let calls = 0;
  const service = createXProfileService({
    fetcher: async () => {
      calls += 1;
      return { status: 200, body: { ...PAYLOAD, pendingCount: calls } };
    },
    readSession: async () => undefined,
    writeSession: async () => undefined,
    now: () => 1_000,
  });
  await service.get("alice", null, "mainnet");
  const forced = await service.get("alice", null, "mainnet", { force: true });
  assert.equal(forced.cached, false, "force skips memory, error backoff and session");
  assert.equal(forced.payload?.pendingCount, 2, "the forced answer replaces the stale payload");
  const after = await service.get("alice", null, "mainnet");
  assert.equal(after.payload?.pendingCount, 2, "the forced 200 is what the cache now serves");
  assert.equal(calls, 2);
});

test("isXProfileInvalidateMessage validates the invalidation shape", async () => {
  const { isXProfileInvalidateMessage, X_PROFILE_INVALIDATE_MESSAGE } = await import("./x-profile-shared.ts");
  assert.equal(isXProfileInvalidateMessage({ type: X_PROFILE_INVALIDATE_MESSAGE, handle: "alice", networkMode: "testnet" }), true);
  assert.equal(isXProfileInvalidateMessage({ type: X_PROFILE_INVALIDATE_MESSAGE }), true);
  assert.equal(isXProfileInvalidateMessage({ type: X_PROFILE_INVALIDATE_MESSAGE, networkMode: "devnet" }), false);
  assert.equal(isXProfileInvalidateMessage({ type: "nope" }), false);
});

test("content.ts wires force fetches, invalidate messages, and the TDZ-safe sync hint", () => {
  assert.ok(contentSrc.indexOf("let sync: SyncHint") < contentSrc.indexOf("createXProfileWidget({"), "let sync must be declared before createXProfileWidget (TDZ)");
  assert.ok(contentSrc.includes("xProfileWidget?.setNetworkMode(sync.networkMode)"), "initial hydration and changes both propagate the mode");
  assert.ok(contentSrc.includes("xProfileFetchMessage(handle, xUserId, networkMode, force)"), "content forwards the one-shot force flag");
  assert.ok(contentSrc.includes("isXProfileInvalidateMessage(message)"), "content listens for worker invalidation pings");
  assert.ok(contentSrc.includes("xProfileWidget?.invalidate({ handle: message.handle ?? null, force: true })"));
  assert.ok(contentSrc.includes("type: X_PROFILE_INVALIDATE_MESSAGE"), "pay-modal close emits the invalidation");
  assert.ok(contentSrc.includes("onAfterClose"), "the pay button forwards a close callback");
  assert.ok(widgetSrc.includes("pendingForceFetch"), "the widget arms a one-shot cache bypass");
});

test("background invalidates the X profile cache on every settled money route", () => {
  assert.ok(backgroundSrc.includes("invalidateXProfileAndNotify(mode)"), "the proxy completion hook calls it");
  for (const route of ["\\/api\\/verify\\/intents\\/", 'pathname === "/api/payments"', 'pathname === "/api/claim/linked"', 'pathname === "/api/refunds/claim"', "\\/api\\/payments\\/"]) {
    assert.ok(backgroundSrc.includes(route), `missing ${route}`);
  }
  const balanceInvalidateBlock = backgroundSrc.slice(
    backgroundSrc.indexOf("if (type === FAZER_BALANCE_INVALIDATE)"),
    backgroundSrc.indexOf("if (type === FAZER_API_PROXY_REQUEST)"),
  );
  assert.ok(
    balanceInvalidateBlock.includes("invalidateXProfileAndNotify(mode)"),
    "web tab and Side Panel payment invalidations also drop that mode's X-profile cache",
  );
  assert.ok(backgroundSrc.includes("isXProfileInvalidateMessage(message)"), "worker accepts content-script invalidation");
  assert.ok(backgroundSrc.includes("listSessionKeys") && backgroundSrc.includes("removeSession"), "session pruning is wired");
  assert.ok(backgroundSrc.includes('opts?.force ? "no-store" : "default"'), "forced fetches bypass HTTP caching");
  assert.ok(backgroundSrc.includes("chrome.tabs.query"), "open X tabs get the repaint ping");
});

test("widget invalidate refreshes in place and a failed refresh keeps the visible payload", () => {
  const invalidate = widgetSrc.slice(widgetSrc.indexOf("    invalidate(opts?: {"), widgetSrc.indexOf("  setNetworkMode(mode: XProfileNetworkMode) {"));
  assert.ok(!invalidate.includes("data = null"), "invalidate must not blank Zone A / Zone B while re-fetching");
  assert.ok(!invalidate.includes("zoneAHost.remove()") && !invalidate.includes("zoneBHost.remove()"), "invalidate must not unmount the zones");
  assert.ok(invalidate.includes('ensureData(handle, { refresh: true })'), "invalidate triggers an in-place forced refresh");
  const ensure = widgetSrc.slice(widgetSrc.indexOf("async function ensureData"), widgetSrc.indexOf("async function copyText"));
  assert.ok(ensure.includes("else if (!data)"), "a transient miss never wipes the on-screen payload");
  assert.ok(ensure.includes("failed = false;"), "a successful refresh clears the failed flag");
  assert.ok(ensure.includes("!opts?.refresh && (asking || data || failed)"), "refresh=true runs beside the cached payload");
});

test("widget discards stale in-flight fetches on navigation and mode switch", () => {
  const ensure = widgetSrc.slice(widgetSrc.indexOf("async function ensureData"), widgetSrc.indexOf("async function copyText"));
  assert.ok(ensure.includes("const seq = ++fetchSeq;"), "each fetch takes a ticket");
  assert.ok(ensure.includes("handle !== next || networkMode !== modeAtStart || seq !== fetchSeq"), "late answers from another handle or mode are dropped");
  assert.ok(ensure.includes("if (seq === fetchSeq) asking = false"), "a superseded fetch does not unlock the newer one");
  assert.ok(ensure.includes("modeAtStart"), "the fetch is pinned to the mode it started under");
  const placeStart = widgetSrc.indexOf("function place():");
  const place = widgetSrc.slice(placeStart, widgetSrc.indexOf("  return {", placeStart));
  assert.ok(place.includes("fetchSeq += 1;"), "leaving or switching profiles discards in-flight answers");
  const setMode = widgetSrc.slice(widgetSrc.indexOf("  setNetworkMode(mode: XProfileNetworkMode) {"));
  assert.ok(setMode.includes("fetchSeq += 1;"), "a mode switch discards the old mode's in-flight fetch");
  const lateId = place.slice(place.indexOf("refetchedWithId = true"));
  assert.ok(!lateId.includes("data = null"), "late-ID upgrade must not blank the visible payload");
});

test("content.ts gates the orb tamper watch on walletMounted", () => {
  assert.ok(contentSrc.includes("let walletMounted = false;"), "the mount flag is declared");
  assert.ok(contentSrc.includes("expectVisible: () => walletMounted && Boolean(prefs) && !prefs?.hidden"), "unmounted startup/background tabs never false-positive detached");
  assert.ok(contentSrc.includes("walletMounted = true;"), "the flag flips once placeWallet mounts the host");
  assert.ok(contentSrc.includes("walletMounted = false;"), "a legitimately hidden orb is not expected visible");
});

test("the public payload caps at 10 with hasMore and 10+ display, tolerating older servers", async () => {
  const { asXProfilePayload, X_PROFILE_MAX_PENDING } = await import("./x-profile-shared.ts");
  const item = (n: number) => ({
    symbol: "USDC", name: "USDC", amount: `${n}`, createdAt: null, expiresAt: null,
    sender: { name: "Vas", handle: "vas_dev", avatar: null },
  });
  // New server shape passes through.
  const full = asXProfilePayload({
    connected: true, isPrivate: false, pendingCount: 10,
    addresses: { baseMainnet: "0x2dF9C51d9909Faa8b3e33fc1508ea316a1417FF4", arcTestnet: null },
    pendingItems: Array.from({ length: 10 }, (_, i) => item(i)),
    hasMore: true, pendingCountDisplay: "10+",
  });
  assert.equal(full?.hasMore, true);
  assert.equal(full?.pendingCountDisplay, "10+");
  assert.equal(full?.pendingItems.length, X_PROFILE_MAX_PENDING);
  // Old server returning >10 items is clamped client-side and flagged hasMore.
  const over = asXProfilePayload({
    connected: true, isPrivate: false, pendingCount: 50,
    addresses: {}, pendingItems: Array.from({ length: 50 }, (_, i) => item(i)),
  });
  assert.equal(over?.pendingItems.length, X_PROFILE_MAX_PENDING);
  assert.equal(over?.hasMore, true);
  assert.equal(over?.pendingCountDisplay, "10+");
  // Payloads without the new fields still validate and default sanely.
  const legacy = asXProfilePayload({ connected: false, isPrivate: false, pendingCount: 2, addresses: {}, pendingItems: [item(1), item(2)] });
  assert.equal(legacy?.hasMore, false);
  assert.equal(legacy?.pendingCountDisplay, "2");
});

test("formatSenderGroupSummary sums same-token groups and marks mixed ones", async () => {
  const { formatSenderGroupSummary } = await import("./x-profile-widget.ts");
  const pay = (amount: string, symbol = "USDC") => ({
    symbol, name: symbol, amount, createdAt: null, expiresAt: null,
    sender: { name: "V", handle: null, avatar: null },
  });
  assert.equal(formatSenderGroupSummary([pay("250")]), "250 USDC");
  assert.equal(formatSenderGroupSummary([pay("100"), pay("150.5"), pay("49.5")]), "300 USDC · 3 pending");
  assert.equal(formatSenderGroupSummary([pay("0.1"), pay("0.2")]), "0.3 USDC · 2 pending");
  assert.equal(formatSenderGroupSummary([pay("100"), pay("50", "NVDAon")]), "100 USDC + 1 more");
  assert.equal(formatSenderGroupSummary([]), "");
});

test("Zone B expands 5 to 10 in place, links 10+ to the handle claim page, keeps the typewriter", () => {
  assert.ok(widgetSrc.includes("X_PROFILE_DEFAULT_VISIBLE_PENDING") && widgetSrc.includes("X_PROFILE_MAX_PENDING"));
  assert.ok(widgetSrc.includes("let showAllPending = false;"), "expansion state exists");
  assert.ok(widgetSrc.includes("showAllPending ? X_PROFILE_MAX_PENDING : X_PROFILE_DEFAULT_VISIBLE_PENDING"), "never renders past 10");
  assert.ok(widgetSrc.includes("`Show ${allItems.length - X_PROFILE_DEFAULT_VISIBLE_PENDING} more`"), "collapsed label");
  assert.ok(widgetSrc.includes('"Show less"'), "expanded label");
  assert.ok(widgetSrc.includes("groupPendingBySender(visibleItems)"), "only visible items group");
  assert.ok(widgetSrc.includes('className = "expand-toggle"'), "the toggle renders inside the card");
  assert.ok(widgetSrc.includes("`${data.pendingCountDisplay} pending · View all on Fazer`"), "hasMore footer copy");
  assert.ok(widgetSrc.includes('url.searchParams.set("platform", "x")') && widgetSrc.includes('url.searchParams.set("handle", handle)'), "deep link carries the handle");
  assert.ok(widgetSrc.includes("meta.textContent = formatSenderGroupSummary(group.payments)"), "accurate sender summary");
  // The Testnet typewriter animation must remain fully intact.
  assert.ok(widgetSrc.includes("@keyframes fazer-testnet-type"), "typewriter keyframes preserved");
  assert.ok(widgetSrc.includes(".mode-pill"), "Testnet pill styles preserved");
  assert.ok(widgetSrc.includes("animation: fazer-testnet-type"), "typewriter animation preserved");
  // Reset on navigation and mode switch.
  assert.equal(widgetSrc.split("showAllPending = false;").length - 1 >= 3, true, "state + both reset sites");
});

test("worker service caches active payloads 2m and empty unlinked payloads 15m", async () => {
  let now = 1_000_000;
  const calls: string[] = [];
  const empty = { connected: false, addresses: {}, isPrivate: false, pendingCount: 0, pendingItems: [] };
  const service = createXProfileService({
    fetcher: async (handle) => {
      calls.push(handle);
      return { status: 200, body: handle === "ghost" ? { ...empty, networkMode: "mainnet" } : { ...PAYLOAD, networkMode: "mainnet" } };
    },
    readSession: async () => undefined,
    writeSession: async () => undefined,
    now: () => now,
  });
  await service.get("alice", null, "mainnet");
  await service.get("ghost", null, "mainnet");
  assert.equal(calls.length, 2);

  // 3 minutes in: the active payload expired but the empty negative cache still answers.
  now += 180_000;
  const active = await service.get("alice", null, "mainnet");
  assert.equal(active.cached, false, "active payloads expire after the 2m TTL");
  const ghost = await service.get("ghost", null, "mainnet");
  assert.equal(ghost.cached, true, "empty unlinked payloads keep answering for 15m");
  assert.equal(calls.length, 3);

  // 16 minutes in: the negative cache expired too.
  now += 16 * 60_000;
  const ghostLate = await service.get("ghost", null, "mainnet");
  assert.equal(ghostLate.cached, false, "the 15m negative TTL eventually refreshes");
});

test("worker service evicts least-recently-used entries past the cache bound", async () => {
  let now = 1_000_000;
  let calls = 0;
  const session = new Map<string, unknown>();
  const service = createXProfileService({
    fetcher: async () => {
      calls += 1;
      return { status: 200, body: { ...PAYLOAD, networkMode: "mainnet" } };
    },
    readSession: async () => undefined,
    writeSession: async (key, value) => {
      session.set(key, value);
    },
    listSessionKeys: async () => [...session.keys()],
    removeSession: async (keys) => {
      for (const key of keys) session.delete(key);
    },
    maxEntries: 3,
    now: () => now,
  });
  await service.get("a", null, "mainnet");
  await service.get("b", null, "mainnet");
  await service.get("c", null, "mainnet");
  // Touch "a" so it is no longer the oldest entry.
  await service.get("a", null, "mainnet");
  await service.get("d", null, "mainnet");
  assert.equal(calls, 4);

  // "b" was the oldest untouched entry: it must re-fetch. "a" and "c" still hit.
  const b = await service.get("b", null, "mainnet");
  assert.equal(b.cached, false, "the LRU victim re-fetches");
  const a = await service.get("a", null, "mainnet");
  assert.equal(a.cached, true, "a recently touched entry survives eviction");
  assert.equal(calls, 5);

  // Session storage is pruned under the same bound.
  const sessionKeys = [...session.keys()].filter((key) => key.startsWith("xprofile:"));
  assert.ok(sessionKeys.length <= 3, `session holds at most 3 entries, got ${sessionKeys.length}`);
});
