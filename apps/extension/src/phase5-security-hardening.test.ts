import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { isAllowedProxyRequest, isIframeHostSenderUrl } from "./sync-store.ts";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

test("authenticated worker, call, push and notification requests reject redirects", () => {
  for (const file of ["background", "active-call-poller", "offscreen", "offscreen-call-engine", "extension-push", "orb-notifications"]) {
    const requests = read(`./${file}.ts`).match(/credentials: "include"[^}]*/g);
    assert.ok(requests?.length, file);
    for (const options of requests) assert.match(options, /redirect: "error"/, file);
  }
  assert.match(read("./offscreen.ts"), /\.\.\.init, redirect: "error"/);
});

test("proxy allowlist normalizes paths and rejects traversal, encoded separators, and prefix bypasses", () => {
  for (const path of [
    "/api/me",
    "/api/wallet",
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
    "/api/resolve/x/alice",
    "/api/verify/intents/550e8400-e29b-41d4-a716-446655440000",
    "/api/payments/550e8400-e29b-41d4-a716-446655440000",
    "/api/users/fazeruser",
  ]) {
    assert.equal(isAllowedProxyRequest("GET", path), true, path);
  }
  for (const path of [
    "/api/me-admin",
    "/api/tokenized-stocks/",
    "/api/tokenized-stocks/x",
    "/api/wallet/export",
    "/api/wallet/../admin",
    "/api/payments/../settings",
    "/api/resolve/",
    "/api/verify/intents/",
    "/api/payments/",
    "/api/%2e%2e/admin",
    "/api/wallet/%2fexport",
    "/api/wallet/%5cexport",
    "/api/wallet\export",
    "https://evil.example/api/me",
    "//evil.example/api/me",
    // v0.2.8 stays least-privilege: vaults and swaps were never added.
    "/api/vaults/state",
    "/api/vaults/markets",
    "/api/vaults/action",
    "/api/vaults",
    "/api/swap/quote",
    "/api/swap/execute",
    "/api/notifications/latest",
  ]) {
    assert.equal(isAllowedProxyRequest("GET", path), false, path);
  }
  assert.equal(isAllowedProxyRequest("POST", "/api/verify/intents/abc/execute"), true);
  assert.equal(isAllowedProxyRequest("POST", "/api/verify/intents/abc/passkey"), true);
  assert.equal(isAllowedProxyRequest("POST", "/api/verify/intents/abc/cancel"), true);
  assert.equal(isAllowedProxyRequest("POST", "/api/verify/intents/abc/refund"), false);
  assert.equal(isAllowedProxyRequest("POST", "/api/payments/abc"), false);
  assert.equal(isAllowedProxyRequest("POST", "/api/payments/abc/refund"), true);
  assert.equal(isAllowedProxyRequest("POST", "/api/vaults/action"), false);
  assert.equal(isAllowedProxyRequest("POST", "/api/swap/execute"), false);
  assert.equal(isAllowedProxyRequest("POST", "/api/tokenized-stocks"), false);
  assert.equal(isAllowedProxyRequest("POST", "/api/pin/set"), false);
  assert.equal(isAllowedProxyRequest("POST", "/api/auth/logout"), false);
  assert.equal(isAllowedProxyRequest("HEAD", "/api/tokenized-stocks"), false);
});

test("v0.2.8 notifications proxy allowlist: full read, mark-read and clear, nothing else", () => {
  assert.equal(isAllowedProxyRequest("GET", "/api/notifications"), true);
  assert.equal(isAllowedProxyRequest("GET", "/api/notifications?limit=1"), true);
  assert.equal(isAllowedProxyRequest("GET", "/api/notifications?limit=20&page=2"), true);
  assert.equal(isAllowedProxyRequest("POST", "/api/notifications/read"), true);
  assert.equal(isAllowedProxyRequest("DELETE", "/api/notifications"), true);
  for (const path of [
    "/api/notifications/latest",
    "/api/notifications/unread",
    "/api/notifications/abc",
  ]) {
    assert.equal(isAllowedProxyRequest("GET", path), false, path);
  }
  assert.equal(isAllowedProxyRequest("POST", "/api/notifications"), false);
  assert.equal(isAllowedProxyRequest("POST", "/api/notifications?limit=1"), false);
  assert.equal(isAllowedProxyRequest("HEAD", "/api/notifications?limit=1"), false);
  assert.equal(isAllowedProxyRequest("DELETE", "/api/notifications/read"), false);
  assert.equal(isAllowedProxyRequest("PUT", "/api/notifications"), false);
});

test("proxy requests still require a bundled iframe-host sender URL", () => {
  const extBase = "chrome-extension://abcdefghijklmnopabcdefghijklmnop/";
  assert.equal(isIframeHostSenderUrl(`${extBase}popup.html`, extBase), false);
  assert.equal(isIframeHostSenderUrl(`${extBase}panel.html`, extBase), true);
  assert.equal(isIframeHostSenderUrl(`${extBase}float.html`, extBase), true);
  for (const url of [
    "https://evil.example",
    "https://fazer.pro",
    "chrome-extension://zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz/float.html",
    `${extBase}offscreen.html`,
    `${extBase}mic-permission.html`,
  ]) {
    assert.equal(isIframeHostSenderUrl(url, extBase), false, url);
  }
});

test("background uses exact origin matching instead of origin prefix matching", () => {
  const source = read("./background.ts");
  assert.ok(source.includes("const EXPECTED_WEB_ORIGIN = new URL(WEB_ORIGIN).origin"));
  assert.ok(source.includes("function isWebOriginUrl(url: unknown): boolean"));
  assert.equal(source.includes("startsWith(WEB_ORIGIN)"), false);
  assert.ok(source.includes("isWebOriginUrl(sender.tab.url)"));
  assert.ok(source.includes("isWebOriginUrl(t.url)"));
});

test("open-url messages reject protocol-relative redirects and backslashes", () => {
  const source = read("./background.ts");
  const section = source.slice(source.indexOf("type === ORB_OPEN_URL_MESSAGE"), source.indexOf("type === ORB_OPEN_MIC_PERMISSION_MESSAGE"));
  assert.ok(section.includes('!route.startsWith("//")'));
  assert.ok(section.includes('!route.includes("\\\\")'));
  assert.ok(section.includes("new URL(route, WEB_ORIGIN).origin === EXPECTED_WEB_ORIGIN"));
});

test("call identifiers are strict UUIDs before ownership, control, and terminal paths", () => {
  const source = read("./background.ts");
  assert.ok(source.includes("CALL_ID_UUID_RE"));
  assert.ok(source.includes("function asValidCallId"));
  for (const marker of [
    "type === OFFSCREEN_CALL_STATE_MESSAGE",
    "type === CALL_ENDED_SYNC_MESSAGE",
    "type === CALL_ACTION_MESSAGE",
    "type === ORB_ACCEPT_CALL_MESSAGE",
    "type === ORB_DECLINE_CALL_MESSAGE",
    "type === ORB_OPEN_MIC_PERMISSION_MESSAGE",
  ]) {
    const section = source.slice(source.indexOf(marker), source.indexOf(marker) + 1200);
    assert.ok(section.includes("asValidCallId"), marker);
  }
  assert.ok(
    source.includes("message.callId === undefined || message.callId === null"),
    "explicit invalid CALL_ACTION identifiers must not fall back to the active call",
  );
});

test("offscreen call-state messages require the bundled offscreen document sender", () => {
  const source = read("./background.ts");
  const section = source.slice(source.indexOf("type === OFFSCREEN_CALL_STATE_MESSAGE"), source.indexOf("type === CALL_STATE_QUERY_MESSAGE"));
  assert.ok(section.includes('sender.url !== chrome.runtime.getURL("offscreen.html")'));
  assert.ok(section.includes("sendResponse?.({ ok: false })"));
});

test("test orb triggers are compiled out of production paths", () => {
  const background = read("./background.ts");
  const content = read("./content.ts");
  assert.ok(background.includes("const isProd = typeof IS_PRODUCTION !== \"undefined\" && IS_PRODUCTION"));
  assert.ok(background.includes("if (!isProd) {"));
  assert.ok(background.includes("if (!isProd && isTestOrbNotifyTrigger(message))"));
  assert.ok(content.includes("declare const IS_PRODUCTION: boolean"));
  assert.equal((content.match(/typeof IS_PRODUCTION !== "undefined" && IS_PRODUCTION/g) ?? []).length >= 2, true);
});

test("ephemeral call keys broker through session storage and never durable local storage", () => {
  const messages = read("./offscreen-messages.ts");
  const sync = read("./fazer-sync.ts");
  const background = read("./background.ts");
  assert.ok(messages.includes('EXTENSION_CALL_KEY_SYNC_MESSAGE = "fazer/call-key-sync"'));
  assert.ok(sync.includes("EXTENSION_CALL_KEY_SYNC_MESSAGE"));
  assert.ok(sync.includes("sendRuntimeMessage({ type: EXTENSION_CALL_KEY_SYNC_MESSAGE, keyRecord })"));
  assert.ok(background.includes("chrome.storage.session.set({ [EXTENSION_CALL_KEY_STORAGE_KEY]: keyRecord })"));
  assert.ok(background.includes("chrome.storage.session.get(EXTENSION_CALL_KEY_STORAGE_KEY)"));
  assert.ok(background.includes("chrome.storage.session.remove(EXTENSION_CALL_KEY_STORAGE_KEY)"));
  assert.ok(background.includes("chrome.storage.local.remove(EXTENSION_CALL_KEY_STORAGE_KEY)"), "legacy local cleanup missing");
  assert.equal(sync.includes("writeLocalStorage({ [EXTENSION_CALL_KEY_STORAGE_KEY]"), false);
});
