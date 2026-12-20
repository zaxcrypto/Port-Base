import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  asOrbSitesPrefs,
  ALL_SITES_ORIGINS,
  computeDynamicOrbMatches,
  DEFAULT_ORB_MATCHES,
  domainToMatchPatterns,
  normalizeCustomDomain,
  ORB_DYNAMIC_SCRIPT_ID,
  ORB_OPEN_OPTIONS_MESSAGE,
  ORB_SITES_KEY,
  ORB_SITES_SYNC_MESSAGE,
  syncDynamicOrbScripts,
} from "./orb-sites.ts";
import { FLOAT_ALIVE_MESSAGE, ORB_CSP_FALLBACK_MESSAGE } from "./orb-lifecycle.ts";

const manifestSrc = readFileSync(new URL("../public/manifest.json", import.meta.url), "utf8");
const contentSrc = readFileSync(new URL("./content.ts", import.meta.url), "utf8");
const backgroundSrc = readFileSync(new URL("./background.ts", import.meta.url), "utf8");
const floatSrc = readFileSync(new URL("./float.ts", import.meta.url), "utf8");
const optionsSrc = readFileSync(new URL("./options.ts", import.meta.url), "utf8");
const lifecycleSrc = readFileSync(new URL("./orb-lifecycle.ts", import.meta.url), "utf8");

test("manifest scopes the orb to the 12 default sites and declares optional all-sites access", () => {
  const manifest = JSON.parse(manifestSrc) as {
    content_scripts: { js: string[]; matches: string[] }[];
    web_accessible_resources: { matches: string[] }[];
    permissions: string[];
    optional_host_permissions?: string[];
    options_ui?: { page?: string; open_in_tab?: boolean };
  };
  const globalEntry = manifest.content_scripts.find((entry) => entry.js.includes("content.js"));
  assert.ok(globalEntry);
  assert.deepEqual(globalEntry.matches, [...DEFAULT_ORB_MATCHES]);
  assert.equal(DEFAULT_ORB_MATCHES.length, 12);
  assert.deepEqual(manifest.web_accessible_resources[0].matches, [...DEFAULT_ORB_MATCHES]);
  assert.ok(manifest.permissions.includes("scripting"));
  assert.deepEqual(manifest.optional_host_permissions, [...ALL_SITES_ORIGINS]);
  assert.deepEqual(manifest.options_ui, { page: "options.html", open_in_tab: true });
});

test("normalizeCustomDomain accepts bare domains and full URLs, canonicalizing to the bare host", () => {
  assert.equal(normalizeCustomDomain("tradingview.com"), "tradingview.com");
  assert.equal(normalizeCustomDomain("  Notion.SO "), "notion.so");
  assert.equal(normalizeCustomDomain("https://www.tradingview.com/chart?sym=BTC"), "tradingview.com");
  assert.equal(normalizeCustomDomain("http://app.notion.so/workspace/abc#section"), "app.notion.so");
  assert.equal(normalizeCustomDomain("https://sub.domain.co.uk:8443/path"), "sub.domain.co.uk");
});

test("normalizeCustomDomain rejects non-domains, wildcards, IPs, localhost and Fazer origins", () => {
  assert.equal(normalizeCustomDomain(""), null);
  assert.equal(normalizeCustomDomain("not a domain"), null);
  assert.equal(normalizeCustomDomain("localhost"), null);
  assert.equal(normalizeCustomDomain("foo.localhost"), null);
  assert.equal(normalizeCustomDomain("127.0.0.1"), null);
  assert.equal(normalizeCustomDomain("[::1]:3000"), null);
  assert.equal(normalizeCustomDomain("*.example.com"), null);
  assert.equal(normalizeCustomDomain("example"), null);
  assert.equal(normalizeCustomDomain("-bad-.example.com"), null);
  assert.equal(normalizeCustomDomain("fazer.pro"), null);
  assert.equal(normalizeCustomDomain("app.fazer.pro"), null);
});

test("domainToMatchPatterns covers the bare domain and all subdomains", () => {
  assert.deepEqual(domainToMatchPatterns("tradingview.com"), [
    "https://tradingview.com/*",
    "https://*.tradingview.com/*",
  ]);
});

test("computeDynamicOrbMatches is all-sites or per-domain, deduplicated", () => {
  assert.deepEqual(computeDynamicOrbMatches({ customDomains: [], allSites: true }), [...ALL_SITES_ORIGINS]);
  assert.deepEqual(
    computeDynamicOrbMatches({ customDomains: ["a.com", "b.io", "a.com"], allSites: false }),
    ["https://a.com/*", "https://*.a.com/*", "https://b.io/*", "https://*.b.io/*"],
  );
  assert.deepEqual(computeDynamicOrbMatches({ customDomains: [], allSites: false }), []);
});

test("asOrbSitesPrefs normalizes and dedupes stored custom domains defensively", () => {
  assert.deepEqual(asOrbSitesPrefs(null), { customDomains: [], allSites: false });
  assert.deepEqual(asOrbSitesPrefs("junk"), { customDomains: [], allSites: false });
  assert.deepEqual(
    asOrbSitesPrefs({ customDomains: ["WWW.A.com/x", "a.com", "bad host", 5], allSites: true }),
    { customDomains: ["a.com"], allSites: true },
  );
});

test("syncDynamicOrbScripts re-registers one shared script and unregisters when empty", async () => {
  const calls: string[] = [];
  let registered: { id: string; matches: string[]; excludeMatches?: string[]; runAt?: string } | null = null;
  const snapshot = () => registered as { id: string; matches: string[]; excludeMatches?: string[]; runAt?: string } | null;
  const api = {
    unregisterContentScripts: async (filter: { ids: string[] }) => {
      calls.push(`unregister:${filter.ids.join(",")}`);
      registered = null;
    },
    registerContentScripts: async (scripts: { id: string; js: string[]; matches: string[]; excludeMatches?: string[]; runAt?: string }[]) => {
      calls.push("register");
      registered = scripts[0];
    },
  };
  await syncDynamicOrbScripts({ customDomains: ["tradingview.com"], allSites: false }, api, "https://fazer.pro");
  assert.deepEqual(calls, ["unregister:fazer-orb-custom-sites", "register"]);
  const got = snapshot();
  assert.equal(got?.id, ORB_DYNAMIC_SCRIPT_ID);
  assert.deepEqual(got?.matches, ["https://tradingview.com/*", "https://*.tradingview.com/*"]);
  assert.ok(got?.excludeMatches?.includes("https://x.com/*"));
  assert.ok(got?.excludeMatches?.includes("https://fazer.pro/*"));
  assert.equal(got?.runAt, "document_idle");

  calls.length = 0;
  await syncDynamicOrbScripts({ customDomains: [], allSites: false }, api, "https://fazer.pro");
  assert.deepEqual(calls, ["unregister:fazer-orb-custom-sites"]);
  assert.equal(registered, null);
});

test("hidden orb lifecycle: attach/detach live in orb-lifecycle and content wires them to prefs", () => {
  assert.ok(contentSrc.includes("createOrbActiveResources"));
  assert.ok(contentSrc.includes("activeResources.attach()"));
  assert.ok(contentSrc.includes("activeResources.detach()"));
  // The call-state query is gated behind attach: never sent while prefs.hidden.
  assert.ok(contentSrc.includes("function queryLiveCallState()"));
  assert.ok(contentSrc.includes("onAttach: () => {") && contentSrc.includes("queryLiveCallState();"));
  assert.ok(!contentSrc.includes('void sendRuntimeMessage({ type: CALL_STATE_QUERY_MESSAGE }).then((response) => {\n    const state'));
  // The hidden flip path routes through syncOrbActiveState, not a bare schedule().
  assert.ok(contentSrc.includes("syncOrbActiveState();"));
  // The worker skips orb delivery entirely while the orb is hidden.
  assert.ok(backgroundSrc.includes("if (await isOrbHidden()) return { ok: false, tabId: null };"));
});

test("fullscreen auto-hide: content tracks fullscreenchange and exempts the tamper watch", () => {
  assert.ok(contentSrc.includes("isDocumentFullscreen(document)"));
  assert.ok(contentSrc.includes("onFullscreenChange"));
  assert.ok(lifecycleSrc.includes('doc.addEventListener("fullscreenchange"'));
  assert.ok(lifecycleSrc.includes('doc.addEventListener("webkitfullscreenchange"'));
  assert.ok(lifecycleSrc.includes('doc.removeEventListener("fullscreenchange"'));
  assert.ok(contentSrc.includes("walletHost.style.display = \"none\""));
  assert.ok(contentSrc.includes("!prefs?.hidden && !inFullscreen"));
  assert.ok(contentSrc.includes("!notifyHost.hidden && !inFullscreen"));
  assert.ok(contentSrc.includes("tamperWatch.pause();"));
});

test("orb click opens the Side Panel directly while float.html keeps FLOAT_ALIVE for the pay modal", () => {
  assert.ok(contentSrc.includes("OPEN_SIDE_PANEL_MESSAGE"));
  assert.equal(contentSrc.includes("createSheetAliveWatch"), false);
  assert.ok(floatSrc.includes("FLOAT_ALIVE_MESSAGE"));
  assert.ok(floatSrc.includes("window.parent.postMessage({ type: FLOAT_ALIVE_MESSAGE }"));
  assert.equal(ORB_CSP_FALLBACK_MESSAGE, "fazer/orb-csp-fallback");
  assert.ok(backgroundSrc.includes('openSidePanelForWindow(windowId, "orb-csp-fallback")'));
});

test("focused fazer.pro tab suppresses duplicate non-call pushes", () => {
  assert.ok(backgroundSrc.includes("hasFocusedFazerTab"));
  assert.ok(backgroundSrc.includes('payload.kind !== "call" && (await hasFocusedFazerTab())'));
  const calls = backgroundSrc.match(/handleIncomingCallPush[\s\S]*?deliverPushPayloadToOrb/g) ?? [];
  assert.ok(!calls.some((chunk) => chunk.includes("hasFocusedFazerTab")), "incoming calls are never suppressed");
});

test("options page sends the sync message and worker re-registers on prefs changes", () => {
  assert.ok(optionsSrc.includes("chrome.permissions.request"));
  assert.ok(optionsSrc.includes("ORB_SITES_SYNC_MESSAGE"));
  assert.ok(optionsSrc.includes("ORB_SITES_KEY"));
  assert.ok(backgroundSrc.includes("resyncOrbSites"));
  assert.ok(backgroundSrc.includes("ORB_SITES_SYNC_MESSAGE"));
  assert.ok(backgroundSrc.includes("ORB_OPEN_OPTIONS_MESSAGE"));
  assert.ok(backgroundSrc.includes("chrome.runtime.openOptionsPage"));
  const bridgeSrc = readFileSync(new URL("./settings-bridge.ts", import.meta.url), "utf8");
  assert.ok(bridgeSrc.includes("ORB_OPEN_OPTIONS_MESSAGE"));
  assert.ok(bridgeSrc.includes("ORB_SITES_GET_MESSAGE"));
  assert.ok(bridgeSrc.includes("ORB_SITES_ADD_MESSAGE"));
  assert.ok(bridgeSrc.includes("ORB_SITES_REMOVE_MESSAGE"));
  assert.ok(bridgeSrc.includes("ORB_SITES_SET_ALL_MESSAGE"));
  assert.ok(bridgeSrc.includes("chrome.permissions.request"));
});
