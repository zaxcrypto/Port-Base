import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { asXProfilePayload, isXProfileFetchMessage, X_PROFILE_CACHE_TTL_MS, xProfileHandleFromPath } from "./x-profile-shared.ts";
import { createXProfileService, xProfileEndpointUrl } from "./x-profile-service.ts";
import { tokenIconDataUri, truncateAddress, zoneBPlacementAction } from "./x-profile-widget.ts";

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
    pendingItems: [{ symbol: "NVDAc", name: "NVIDIA Corporation", amount: "1.172", isPasswordLocked: true }],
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
  assert.equal(valid.pendingItems[0]?.isPasswordLocked, true);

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

test("isXProfileFetchMessage validates handle grammar", () => {
  assert.equal(isXProfileFetchMessage({ type: "fazer/x-profile/fetch", handle: "jesse" }), true);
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

test("worker service never caches errors or rate limits", async () => {
  let fetches = 0;
  const service = createXProfileService({
    fetcher: async () => {
      fetches += 1;
      return { status: 429, body: null };
    },
    readSession: async () => undefined,
    writeSession: async () => {},
    now: () => Date.now(),
  });
  const limited = await service.get("jesse");
  assert.equal(limited.ok, false);
  assert.equal(limited.status, 429);
  // A retry after a 429 goes back to the network rather than serving the failure forever.
  await service.get("jesse");
  assert.equal(fetches, 2);
});

test("worker service falls back to the session cache across worker restarts", async () => {
  let fetches = 0;
  const stored = {
    at: Date.now(),
    status: 200,
    payload: payload(),
  };
  const service = createXProfileService({
    fetcher: async () => {
      fetches += 1;
      return { status: 200, body: payload() };
    },
    readSession: async (key) => (key === "xprofile:jesse" ? stored : undefined),
    writeSession: async () => {},
    now: () => Date.now(),
  });
  // Memory is empty (fresh worker) but the session answer is fresh: zero network.
  const result = await service.get("jesse");
  assert.equal(result.ok, true);
  assert.equal(result.cached, true);
  assert.equal(fetches, 0);
});

test("xProfileEndpointUrl targets the public endpoint with the handle", () => {
  assert.equal(
    xProfileEndpointUrl("https://fazer.pro", "jesse"),
    "https://fazer.pro/api/public/x-profile?handle=jesse",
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
  assert.ok(contentSrc.includes("sendRuntimeMessage(xProfileFetchMessage(handle))"), "fetches only via the worker");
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
  assert.deepEqual([...manifest.permissions].sort(), ["idle", "notifications", "offscreen", "sidePanel", "storage"]);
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
  assert.ok(widgetSrc.includes("badge.textContent = String(data.pendingCount)"));
});
