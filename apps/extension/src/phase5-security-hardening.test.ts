import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { isAllowedProxyRequest } from "./sync-store.ts";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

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
    "/api/resolve/x/alice",
    "/api/verify/intents/550e8400-e29b-41d4-a716-446655440000",
    "/api/payments/550e8400-e29b-41d4-a716-446655440000",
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
  ]) {
    assert.equal(isAllowedProxyRequest("GET", path), false, path);
  }
  assert.equal(isAllowedProxyRequest("POST", "/api/verify/intents/abc/execute"), true);
  assert.equal(isAllowedProxyRequest("POST", "/api/verify/intents/abc/passkey"), true);
  assert.equal(isAllowedProxyRequest("POST", "/api/verify/intents/abc/cancel"), true);
  assert.equal(isAllowedProxyRequest("POST", "/api/verify/intents/abc/refund"), false);
  assert.equal(isAllowedProxyRequest("POST", "/api/payments/abc"), false);
  assert.equal(isAllowedProxyRequest("POST", "/api/tokenized-stocks"), false);
  assert.equal(isAllowedProxyRequest("HEAD", "/api/tokenized-stocks"), false);
});

test("proxy allowlist admits only the unread-count read of /api/notifications", () => {
  assert.equal(isAllowedProxyRequest("GET", "/api/notifications?limit=1"), true);
  for (const path of [
    "/api/notifications",
    "/api/notifications?limit=2",
    "/api/notifications?limit=1&page=2",
    "/api/notifications?limit=0",
    "/api/notifications?Limit=1",
    "/api/notifications/?limit=1",
    "/api/notifications/latest",
    "/api/notifications?limit=1/../x",
    "/api/notifications%3flimit=1",
  ]) {
    assert.equal(isAllowedProxyRequest("GET", path), false, path);
  }
  assert.equal(isAllowedProxyRequest("POST", "/api/notifications?limit=1"), false);
  assert.equal(isAllowedProxyRequest("HEAD", "/api/notifications?limit=1"), false);
  assert.equal(isAllowedProxyRequest("DELETE", "/api/notifications?limit=1"), false);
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
