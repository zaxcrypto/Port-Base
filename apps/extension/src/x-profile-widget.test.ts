import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { asXProfilePayload, isXProfileFetchMessage, X_PROFILE_CACHE_TTL_MS, xProfileHandleFromPath } from "./x-profile-shared.ts";
import { createXProfileService, ERROR_COOLDOWN_MS, xProfileEndpointUrl } from "./x-profile-service.ts";
import {
  extractXUserIdFromDom,
  formatCompactExpiry,
  formatCompactRelativeTime,
  groupPendingBySender,
  tokenIconDataUri,
  truncateAddress,
  zoneBPlacementAction,
} from "./x-profile-widget.ts";

const contentSrc = readFileSync(new URL("./content.ts", import.meta.url), "utf8");
const widgetSrc = readFileSync(new URL("./x-profile-widget.ts", import.meta.url), "utf8");
const backgroundSrc = readFileSync(new URL("./background.ts", import.meta.url), "utf8");
const manifestSrc = readFileSync(new URL("../public/manifest.json", import.meta.url), "utf8");

/** A valid endpoint payload for reuse. */
function payload(overrides: Record<string, unknown> = {}) {
  return {
    connected: true,
    addresses: { baseMainnet: "0x2dF9C51d9909Faa8b3e33fc1508ea316a1417FF4", arcTestnet: null },
    isPrivate: false,
    pendingCount: 1,
    pendingItems: [
      {
        symbol: "NVDAc",
        name: "NVIDIA Corporation",
        amount: "1.172",
        createdAt: "2026-12-12T10:00:00.000Z",
        expiresAt: "2026-12-18T10:00:00.000Z",
        sender: { name: "Vas", handle: "vas_dev", avatar: "/ai-avatars/nova-ai.svg" },
      },
    ],
    ...overrides,
  };
}

test("xProfileHandleFromPath accepts profiles and their sub-tabs only", () => {
  assert.equal(xProfileHandleFromPath("/jesse"), "jesse");
  assert.equal(xProfileHandleFromPath("/Jesse"), "jesse");
  assert.equal(xProfileHandleFromPath("/jesse/"), "jesse");
  assert.equal(xProfileHandleFromPath("/jesse/with_replies"), "jesse");
  assert.equal(xProfileHandleFromPath("/jesse/highlights"), "jesse");
  assert.equal(xProfileHandleFromPath("/jesse/media"), "jesse");
  assert.equal(xProfileHandleFromPath("/jesse/likes"), "jesse");
});

test("xProfileHandleFromPath strictly rejects posts, app pages and non-profiles", () => {
  assert.equal(xProfileHandleFromPath("/jesse/status/1234567890"), null);
  assert.equal(xProfileHandleFromPath("/jesse/status/1234567890/photo/1"), null);
  for (const appPage of ["/home", "/explore", "/notifications", "/messages", "/search", "/compose", "/settings", "/i/flow/login", "/compose/post"]) {
    assert.equal(xProfileHandleFromPath(appPage), null, appPage);
  }
  assert.equal(xProfileHandleFromPath("/"), null);
  assert.equal(xProfileHandleFromPath("/has-dash"), null);
  assert.equal(xProfileHandleFromPath("/way_too_long_handle_name"), null);
  assert.equal(xProfileHandleFromPath("/../etc"), null);
});

test("asXProfilePayload validates the exact response shape and drops malformed input", () => {
  const valid = asXProfilePayload(payload());
  assert.ok(valid);
  assert.equal(valid.connected, true);
  assert.equal(valid.pendingItems[0]?.symbol, "NVDAc");
  assert.equal(valid.pendingItems[0]?.createdAt, "2026-12-12T10:00:00.000Z");
  assert.equal(valid.pendingItems[0]?.sender.handle, "vas_dev");

  assert.equal(asXProfilePayload(null), null);
  assert.equal(asXProfilePayload({}), null);
  assert.equal(asXProfilePayload(payload({ connected: "yes" })), null);
  assert.equal(asXProfilePayload(payload({ pendingItems: [{ symbol: "USDC" }] })), null);
  // Non-hex addresses never reach the UI.
  const dirty = asXProfilePayload(payload({ addresses: { baseMainnet: "javascript:alert(1)", arcTestnet: "0xnothex" } }));
  assert.equal(dirty?.addresses.baseMainnet, null);
  assert.equal(dirty?.addresses.arcTestnet, null);
});

test("asXProfilePayload never carries sender, memo, deposit or secret fields even if present", () => {
  const leaked = payload({
    senderAddress: "0xdeadbeef",
    memo: "secret note",
    depositId: 42,
    userId: "internal-id",
    claimPasswordHash: "hash",
  });
  const parsed = asXProfilePayload(leaked);
  assert.ok(parsed);
  const serialized = JSON.stringify(parsed);
  for (const forbidden of ["senderAddress", "memo", "depositId", "userId", "claimPasswordHash", "0xdeadbeef", "secret note", "internal-id"]) {
    assert.equal(serialized.includes(forbidden), false, forbidden);
  }
});

test("isXProfileFetchMessage validates handle grammar and the optional numeric user ID", () => {
  assert.equal(isXProfileFetchMessage({ type: "fazer/x-profile/fetch", handle: "jesse" }), true);
  assert.equal(isXProfileFetchMessage({ type: "fazer/x-profile/fetch", handle: "jesse", xUserId: "44196397" }), true);
  assert.equal(isXProfileFetchMessage({ type: "fazer/x-profile/fetch", handle: "jesse", xUserId: null }), true);
  assert.equal(isXProfileFetchMessage({ type: "fazer/x-profile/fetch", handle: "jesse", xUserId: "not-a-number" }), false);
  assert.equal(isXProfileFetchMessage({ type: "fazer/x-profile/fetch", handle: "jesse", xUserId: "12345678901234567890" }), false);
  assert.equal(isXProfileFetchMessage({ type: "fazer/x-profile/fetch", handle: "jesse", xUserId: 42 }), false);
  assert.equal(isXProfileFetchMessage({ type: "fazer/x-profile/fetch", handle: "bad handle!" }), false);
  assert.equal(isXProfileFetchMessage({ type: "fazer/x-profile/fetch" }), false);
  assert.equal(isXProfileFetchMessage({ type: "other", handle: "jesse" }), false);
  assert.equal(isXProfileFetchMessage(null), false);
});

test("worker service fetches once per handle and serves repeats from cache", async () => {
  let fetches = 0;
  let now = 1_000_000;
  const service = createXProfileService({
    fetcher: async () => {
      fetches += 1;
      return { status: 200, body: payload() };
    },
    readSession: async () => undefined,
    writeSession: async () => {},
    now: () => now,
  });
  const first = await service.get("jesse");
  assert.equal(first.ok, true);
  assert.equal(first.cached, false);
  assert.equal(fetches, 1);

  // Repeats inside the TTL never hit the network - the tab-switch dedupe guarantee.
  for (let i = 0; i < 5; i += 1) {
    const repeat = await service.get("jesse");
    assert.equal(repeat.ok, true);
    assert.equal(repeat.cached, true);
  }
  assert.equal(fetches, 1);

  // Case-insensitive: @Jesse and jesse share one entry.
  await service.get("JESSE");
  assert.equal(fetches, 1);

  // After the TTL the next view refreshes once.
  now += X_PROFILE_CACHE_TTL_MS + 1;
  const refreshed = await service.get("jesse");
  assert.equal(refreshed.cached, false);
  assert.equal(fetches, 2);
});

test("worker service dedupes concurrent in-flight requests into one fetch", async () => {
  let fetches = 0;
  const service = createXProfileService({
    fetcher: async () => {
      fetches += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return { status: 200, body: payload() };
    },
    readSession: async () => undefined,
    writeSession: async () => {},
    now: () => Date.now(),
  });
  const results = await Promise.all([service.get("jesse"), service.get("jesse"), service.get("jesse"), service.get("Jesse")]);
  assert.equal(fetches, 1);
  assert.ok(results.every((result) => result.ok));
});

test("worker service backs off briefly on errors, then recovers on its own", async () => {
  let fetches = 0;
  let now = 1_000_000;
  const service = createXProfileService({
    fetcher: async () => {
      fetches += 1;
      return { status: fetches === 1 ? 429 : 200, body: fetches === 1 ? null : payload() };
    },
    readSession: async () => undefined,
    writeSession: async () => {},
    now: () => now,
  });
  const limited = await service.get("jesse");
  assert.equal(limited.ok, false);
  assert.equal(limited.status, 429);
  // Inside the cooldown the failure is replayed without another request - a tab burst can never hammer.
  for (let i = 0; i < 3; i += 1) {
    const again = await service.get("jesse");
    assert.equal(again.ok, false);
    assert.equal(again.status, 429);
  }
  assert.equal(fetches, 1);
  // The cooldown expires on its own: the next navigation retries and can recover cleanly.
  now += ERROR_COOLDOWN_MS + 1;
  const recovered = await service.get("jesse");
  assert.equal(recovered.ok, true);
  assert.equal(fetches, 2);
});

test("worker service falls back to the session cache across worker restarts", async () => {
  let fetches = 0;
  const stored = {
    at: Date.now(),
    result: { status: 200, payload: payload() },
  };
  const service = createXProfileService({
    fetcher: async () => {
      fetches += 1;
      return { status: 200, body: payload() };
    },
    readSession: async (key) => (key === "xprofile:mainnet:jesse:" ? stored : undefined),
    writeSession: async () => {},
    now: () => Date.now(),
  });
  // Memory is empty (fresh worker) but the session answer is fresh: zero network.
  const result = await service.get("jesse");
  assert.equal(result.ok, true);
  assert.equal(result.cached, true);
  assert.equal(fetches, 0);
});

test("worker service roundtrips its own session write through the session read", async () => {
  // The regression guard for the { at, result: { status, payload } } envelope: whatever writeSession
  // persists must be exactly what asEntry can read back on the next cold start.
  const session = new Map<string, unknown>();
  let fetches = 0;
  const service = createXProfileService({
    fetcher: async () => {
      fetches += 1;
      return { status: 200, body: payload() };
    },
    readSession: async (key) => session.get(key),
    writeSession: async (key, value) => {
      session.set(key, value);
    },
    now: () => Date.now(),
  });
  await service.get("jesse");
  assert.equal(fetches, 1);

  const cold = createXProfileService({
    fetcher: async () => {
      fetches += 1;
      return { status: 200, body: payload() };
    },
    readSession: async (key) => session.get(key),
    writeSession: async (key, value) => {
      session.set(key, value);
    },
    now: () => Date.now(),
  });
  const warm = await cold.get("jesse");
  assert.equal(warm.ok, true);
  assert.equal(warm.cached, true);
  assert.equal(warm.payload?.pendingItems[0]?.sender.handle, "vas_dev");
  assert.equal(fetches, 1, "session entry must satisfy the cold start with zero network");
});

test("groupPendingBySender groups by handle or name, preserving first-seen order", () => {
  const item = (amount: string, sender: { name: string; handle: string | null; avatar: string | null }) => ({
    symbol: "USDC",
    name: "USDC",
    amount,
    createdAt: null,
    expiresAt: null,
    sender,
  });
  const vas = { name: "Vas", handle: "vas_dev", avatar: null };
  const vas2 = { name: "Vas", handle: "VAS_dev", avatar: null };
  const anon = { name: "Fazer user", handle: null, avatar: null };
  const groups = groupPendingBySender([
    item("1", vas),
    item("2", anon),
    item("3", vas2),
    item("4", { name: "Fazer User", handle: null, avatar: null }),
  ]);
  assert.equal(groups.length, 2);
  assert.equal(groups[0]?.key, "h:vas_dev");
  assert.deepEqual(groups[0]?.payments.map((p) => p.amount), ["1", "3"]);
  assert.equal(groups[1]?.key, "n:fazer user");
  assert.deepEqual(groups[1]?.payments.map((p) => p.amount), ["2", "4"]);
});

test("formatCompactRelativeTime and formatCompactExpiry render the compact labels", () => {
  const now = Date.parse("2026-12-12T12:00:00.000Z");
  assert.equal(formatCompactRelativeTime("2026-12-12T11:59:40.000Z", now), "just now");
  assert.equal(formatCompactRelativeTime("2026-12-12T11:30:00.000Z", now), "30m ago");
  assert.equal(formatCompactRelativeTime("2026-12-12T10:00:00.000Z", now), "2h ago");
  assert.equal(formatCompactRelativeTime("2026-12-09T12:00:00.000Z", now), "3d ago");
  assert.equal(formatCompactRelativeTime(null, now), null);
  assert.equal(formatCompactRelativeTime("not-a-date", now), null);

  assert.equal(formatCompactExpiry("2026-12-18T12:00:00.000Z", now), "Exp 6d");
  assert.equal(formatCompactExpiry("2026-12-13T00:00:00.000Z", now), "Exp 12h");
  assert.equal(formatCompactExpiry("2026-12-12T12:30:00.000Z", now), "Exp <1h");
  assert.equal(formatCompactExpiry("2026-12-12T11:00:00.000Z", now), null);
  assert.equal(formatCompactExpiry(null, now), null);
});

test("xProfileEndpointUrl targets the public endpoint with handle and optional user ID", () => {
  assert.equal(
    xProfileEndpointUrl("https://fazer.pro", "jesse"),
    "https://fazer.pro/api/public/x-profile?handle=jesse&networkMode=mainnet",
  );
  assert.equal(
    xProfileEndpointUrl("https://fazer.pro", "jesse", "44196397"),
    "https://fazer.pro/api/public/x-profile?handle=jesse&xUserId=44196397&networkMode=mainnet",
  );
  assert.equal(
    xProfileEndpointUrl("https://fazer.pro", "jesse", "not-numeric"),
    "https://fazer.pro/api/public/x-profile?handle=jesse&networkMode=mainnet",
  );
  assert.equal(
    xProfileEndpointUrl("https://fazer.pro", "jesse", null),
    "https://fazer.pro/api/public/x-profile?handle=jesse&networkMode=mainnet",
  );
});

test("truncateAddress compresses middle hex", () => {
  assert.equal(truncateAddress("0x2dF9C51d9909Faa8b3e33fc1508ea316a1417FF4"), "0x2dF9...7FF4");
  assert.equal(truncateAddress("0x1234"), "0x1234");
});

test("tokenIconDataUri resolves stock apiSymbols to orb icons and falls back cleanly", () => {
  assert.ok(tokenIconDataUri("NVDAc")?.startsWith("data:image/png"));
  assert.ok(tokenIconDataUri("AAPL")?.startsWith("data:image/png"));
  assert.ok(tokenIconDataUri("SNDKc")?.startsWith("data:image/"));
  // USDC and unknowns get no stock icon: the UI draws its own USDC badge instead.
  assert.equal(tokenIconDataUri("USDC"), null);
  assert.equal(tokenIconDataUri("ZZZZ"), null);
});

test("content script wiring: widget places on X only, fetches through the worker, zero console spam", () => {
  assert.ok(contentSrc.includes("createXProfileWidget"), "widget created");
  assert.ok(contentSrc.includes("xProfileWidget?.place()"), "placed in the shared mutation cycle");
  assert.ok(contentSrc.includes("xProfileWidget?.teardown()"), "torn down with everything else");
  assert.ok(contentSrc.includes("sendRuntimeMessage(xProfileFetchMessage(handle, xUserId, networkMode, force))"), "fetches only via the worker");
  assert.equal(/console\.(log|info|debug)/.test(contentSrc), false, "no console spam in content script");
});

test("background wiring: service answers widget messages with no credentials", () => {
  assert.ok(backgroundSrc.includes("createXProfileService"), "service created");
  assert.ok(backgroundSrc.includes("isXProfileFetchMessage(message)"), "message handled");
  assert.ok(backgroundSrc.includes('credentials: "omit"'), "public fetch carries no cookies");
  assert.ok(backgroundSrc.includes("chrome.storage.session"), "session cache backing");
});

test("manifest permissions are unchanged from the 0.2.4 store set", () => {
  const manifest = JSON.parse(manifestSrc) as { permissions: string[]; host_permissions?: string[] };
  assert.deepEqual([...manifest.permissions].sort(), ["activeTab", "idle", "notifications", "offscreen", "scripting", "sidePanel", "storage"]);
  assert.equal(manifest.host_permissions, undefined, "host permissions come from the build, never the source manifest");
});

test("Zone B placement state machine: delayed sidebar mount then React wipe", () => {
  // Timeline of one profile view, exactly what live X does:
  //   1. sidebar not mounted yet (X lazy-loads it) -> host must stay removed, no crash
  //   2. sidebar mounts -> insert
  //   3. precisely anchored -> skip every later mutation (zero cost per frame)
  //   4. React wipes the sidebar (host disconnects) -> insert again, still no API involvement
  const anchor = { parent: {}, before: {}, precise: true } as never;

  assert.equal(zoneBPlacementAction(false, false, null), "remove");
  assert.equal(zoneBPlacementAction(false, false, null), "remove");

  assert.equal(zoneBPlacementAction(false, false, anchor), "insert");

  assert.equal(zoneBPlacementAction(true, true, anchor), "skip");
  assert.equal(zoneBPlacementAction(true, true, anchor), "skip");

  assert.equal(zoneBPlacementAction(false, true, anchor), "insert");
  assert.equal(zoneBPlacementAction(true, true, anchor), "skip");

  // Sidebar disappearing entirely (navigated to a narrow view) removes the host cleanly.
  assert.equal(zoneBPlacementAction(true, true, null), "remove");
});

test("Zone B re-injection is structurally free of data fetches", () => {
  // The regression guard behind "0 extra API requests": the anchoring path may only move the host
  // element. ensureData (the only fetch trigger) must not be referenced inside anchorZones, render,
  // or the placement helpers.
  const anchorZonesBody = widgetSrc.slice(widgetSrc.indexOf("function anchorZones"), widgetSrc.indexOf("function place()"));
  assert.equal(anchorZonesBody.includes("ensureData"), false);
  assert.equal(anchorZonesBody.includes("sendRequest"), false);
  const renderBody = widgetSrc.slice(widgetSrc.indexOf("function render()"), widgetSrc.indexOf("function anchorZones"));
  assert.equal(renderBody.includes("sendRequest"), false);
  assert.equal(renderBody.includes("ensureData"), false);
});

test("Zone B detection is structure-agnostic across X app versions", () => {
  // The old app's testids AND the new app's semantic landmarks are both probed.
  assert.ok(widgetSrc.includes('[data-testid="sidebarColumn"]'));
  assert.ok(widgetSrc.includes('querySelectorAll<HTMLElement>("aside")'));
  // Headings are matched exactly, never by loose substring that posts could contain.
  assert.ok(widgetSrc.includes("/^live on x$/i"));
  // The precise-anchor fast path exists so steady-state frames cost nothing.
  assert.ok(widgetSrc.includes("zoneBHost.isConnected && zoneBPrecise"));
});

test("Zone B always renders on profiles for all three data states", () => {
  // pending > 0 list, zero pending pill, and private pill are all produced in renderZoneB.
  assert.ok(widgetSrc.includes("No payments waiting"));
  assert.ok(widgetSrc.includes("Pending funds hidden by user"));
  // The count badge was removed per the approved design: nothing may count payments in the header.
  assert.equal(widgetSrc.includes('className = "badge"'), false, "no count badge in the Zone B header");
  assert.equal(widgetSrc.includes("String(data.pendingCount)"), false, "the header never prints the count");
});

test("Zone B pending list: sender groups, chips, summary and the claim link", () => {
  assert.ok(widgetSrc.includes("groupPendingBySender"), "items are grouped by sender");
  assert.ok(widgetSrc.includes("formatSenderGroupSummary(group.payments)"), "multi-payment senders get an accurate summary");
  assert.ok(widgetSrc.includes("slice(0, 2)"), "at most two token chips per sender row");
  assert.ok(widgetSrc.includes('className = "plus"'), "the + marker exists for >2 payments");
  assert.ok(widgetSrc.includes("Claim on Fazer"), "the claim deep link is rendered");
  assert.ok(widgetSrc.includes('new URL("/claim", webOrigin)'), "the link points at the site origin");
  assert.ok(widgetSrc.includes("expandedSenders"), "expansion is tracked per sender");
  // The send flow stays DOM-local: expanding a sender can never produce a request.
  const listBody = widgetSrc.slice(widgetSrc.indexOf("function renderPendingList"), widgetSrc.indexOf("function claimFooter"));
  assert.equal(listBody.includes("sendRequest"), false);
});

test("widget stays free of polling and retry loops", () => {
  assert.equal(widgetSrc.includes("setInterval"), false, "no polling interval");
  // The only timers allowed are the copy button's 1.2s "Copied" reset, the 300ms navigation
  // debounce, and the one-shot 1500ms user-ID grace wait - never a data retry or poll.
  assert.equal((widgetSrc.match(/setTimeout\(/g) ?? []).length, 3, "copy reset, nav debounce and the ID grace timer");
  assert.ok(widgetSrc.includes("}, 1500)"), "the ID grace wait is one fixed 1500ms shot");
  assert.ok(widgetSrc.includes("}, navDebounceMs)"), "the navigation debounce is one fixed shot");
});

test("widget debounces profile navigation and skips everything while signed out", () => {
  // Rapid @a -> @b -> @c hops: every place() cancels the prior navTimer so only the settled
  // destination reaches ensureData after X_PROFILE_NAV_DEBOUNCE_MS.
  assert.ok(widgetSrc.includes("X_PROFILE_NAV_DEBOUNCE_MS"), "shared 300ms debounce constant");
  assert.ok(widgetSrc.includes("deps.navDebounceMs ?? X_PROFILE_NAV_DEBOUNCE_MS"), "debounce is overridable for tests");
  assert.ok(widgetSrc.includes("let navTimer"), "nav debounce timer exists");
  assert.ok(widgetSrc.includes("clearNavTimer"), "nav debounce is cancelled on nav, sign-out and teardown");
  const placeStart = widgetSrc.indexOf("function place():");
  const place = widgetSrc.slice(placeStart, widgetSrc.indexOf("  return {", placeStart));
  assert.ok(place.indexOf("if (!signedIn)") < place.indexOf("xProfileHandleFromPath(location.pathname)"), "signed-out gate runs before any DOM work");
  assert.ok(place.includes("navTimer = setTimeout(() => {"), "profile changes go through the debounce");
  assert.ok(place.includes("if (!signedIn || handle !== current || data || failed || asking) return;"), "a cancelled hop never fetches");
  // Signed-in gate and handle.
  assert.ok(widgetSrc.includes("isSignedIn?: () => boolean"), "signed-in probe is an injectable dep");
  assert.ok(widgetSrc.includes("deps.isSignedIn ?? (() => true)"), "defaults to signed-in for backwards compatibility");
  assert.ok(widgetSrc.includes("setSignedIn(next: boolean)"), "sign-in flips re-mount the widget");
  const setSignedInBody = widgetSrc.slice(widgetSrc.indexOf("setSignedIn(next: boolean)"), widgetSrc.indexOf("    teardown() {"));
  assert.ok(setSignedInBody.includes("clearNavTimer()") && setSignedInBody.includes("clearIdTimer()"), "signing out cancels every pending timer");
  assert.ok(setSignedInBody.includes("zoneAHost.remove()") && setSignedInBody.includes("zoneBHost.remove()"), "signing out unmounts both zones");
  assert.equal(setSignedInBody.includes("sendRequest"), false, "signing out fires zero requests");
});

test("content script wires the signed-in hint and sign-in flips to the widget", () => {
  assert.ok(contentSrc.includes("isSignedIn: () => sync.signedIn"), "widget follows the sync hint's sign-in flag");
  assert.ok(contentSrc.includes("xProfileWidget?.setSignedIn(sync.signedIn)"), "hydration and SYNC_KEY changes propagate sign-in");
});

/** Minimal Document stand-in: enough surface for the ld+json scan plus a null findProfileNameBlock. */
function fakeDoc(scripts: { textContent: string | null }[]): Document {
  return {
    querySelector: () => null,
    querySelectorAll: (selector: string) => (selector.includes("ld+json") ? scripts : []),
  } as unknown as Document;
}

test("extractXUserIdFromDom reads a handle-verified ld+json block", () => {
  const ld = (value: unknown) => ({ textContent: JSON.stringify(value) });
  // Top-level ProfilePage with the numeric identifier - the real X page emits the bare handle.
  assert.equal(
    extractXUserIdFromDom(fakeDoc([ld({ "@type": "ProfilePage", additionalName: "jesse", identifier: "44196397" })]), "jesse"),
    "44196397",
  );
  // A leading @ is tolerated too.
  assert.equal(
    extractXUserIdFromDom(fakeDoc([ld({ "@type": "ProfilePage", additionalName: "@jesse", identifier: "44196397" })]), "jesse"),
    "44196397",
  );
  // alternateName also proves the handle; identifier may nest under { value }.
  assert.equal(
    extractXUserIdFromDom(
      fakeDoc([ld({ "@type": "ProfilePage", mainEntity: { alternateName: "@Jesse", identifier: { value: "295218901" } } })]),
      "jesse",
    ),
    "295218901",
  );
  // Author-carried IDs count too.
  assert.equal(
    extractXUserIdFromDom(fakeDoc([ld({ author: { additionalName: "@jesse", identifier: "12" } })]), "jesse"),
    "12",
  );
  // A stale SPA block for the PREVIOUS profile must never leak its ID.
  assert.equal(
    extractXUserIdFromDom(fakeDoc([ld({ "@type": "ProfilePage", additionalName: "@someoneelse", identifier: "999" })]), "jesse"),
    null,
  );
  // Non-numeric or oversized identifiers are not user IDs.
  assert.equal(
    extractXUserIdFromDom(fakeDoc([ld({ additionalName: "@jesse", identifier: "not-a-number" })]), "jesse"),
    null,
  );
  assert.equal(extractXUserIdFromDom(fakeDoc([{ textContent: "not json" }, { textContent: null }]), "jesse"), null);
  assert.equal(extractXUserIdFromDom(fakeDoc([]), "jesse"), null);
});

test("extractXUserIdFromDom also probes the follow button and /i/user/ link inside the verified header", () => {
  // The DOM fallbacks live behind findProfileNameBlock so stale regions can never match.
  const body = widgetSrc.slice(widgetSrc.indexOf("export function extractXUserIdFromDom"), widgetSrc.indexOf("SIDEBAR_HEADINGS"));
  assert.ok(body.includes("findProfileNameBlock(doc, handle)"), "fallbacks stay scoped to the verified header");
  assert.ok(widgetSrc.includes("/^(\\d{1,19})-(follow|unfollow)$/"), "follow/unfollow testid carries the ID");
  assert.ok(body.includes("FOLLOW_TESTID"), "the testid pattern is applied inside the region");
  assert.ok(body.includes("USER_LINK"), "the /i/user/ link pattern is applied inside the region");
  assert.ok(body.includes('article, [role="tablist"]'), "the header region stops before the timeline");
});

test("user ID flows end to end: DOM -> message -> worker -> URL", () => {
  assert.ok(widgetSrc.includes("extractXUserIdFromDom(document, current)"), "the content side extracts the ID");
  assert.ok(widgetSrc.includes("sendRequest(next, xUserId, modeAtStart, force)"), "the widget passes the ID through");
  assert.ok(contentSrc.includes("xProfileFetchMessage(handle, xUserId, networkMode, force)"), "the message carries it");
  assert.ok(backgroundSrc.includes("xProfileEndpointUrl(WEB_ORIGIN, handle, xUserId, networkMode)"), "the worker puts it on the URL");
  assert.ok(backgroundSrc.includes("message.xUserId ?? null"), "the worker forwards the message field");
});

test("the fetch waits for the ID before firing bare, and re-asks once when it hydrates late", () => {
  assert.ok(widgetSrc.includes("idTimer"), "the 1500ms grace timer exists");
  assert.ok(widgetSrc.includes("refetchedWithId"), "a late ID re-asks exactly once");
  assert.ok(widgetSrc.includes("data.connected === false"), "only a no-ID miss earns the re-ask");
  assert.ok(widgetSrc.includes("clearIdTimer"), "the timer is cleaned up on navigation and teardown");
});

test("Zone A renders a flat non-expandable Fazer Verified row when connected without addresses", () => {
  const zoneA = widgetSrc.slice(widgetSrc.indexOf("function renderZoneA"), widgetSrc.indexOf("function renderZoneB"));
  assert.ok(zoneA.includes("rows.length === 0"), "the no-address branch exists");
  assert.ok(zoneA.includes("Fazer Verified"), "the flat verified row renders");
  const flat = zoneA.slice(zoneA.indexOf("rows.length === 0"), zoneA.indexOf("const acc ="));
  assert.equal(flat.includes("acc-chips"), false, "no chain chips on the flat row");
  assert.equal(flat.includes("chevron"), false, "no chevron on the flat row");
  assert.equal(flat.includes("addEventListener"), false, "the flat row is not clickable");
});

test("Zone B renders no password-lock hints anywhere", () => {
  assert.equal(widgetSrc.includes("isPasswordLocked"), false, "no lock flag is consumed");
  assert.equal(widgetSrc.includes("lockIcon"), false, "no lock glyph");
  assert.equal(widgetSrc.includes("plock"), false, "no lock icon style");
  assert.equal(widgetSrc.includes("lockword"), false, "no Locked label");
  assert.ok(widgetSrc.includes("Unclaimed"), "the unclaimed status pill stays");
});
