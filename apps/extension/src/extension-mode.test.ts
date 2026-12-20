import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import {
  canInjectContentScript,
  isFloatingOrbSupportedUrl,
  isOpenSidePanelMessage,
  OPEN_SIDE_PANEL_MESSAGE,
} from "./extension-mode.ts";

test("canInjectContentScript excludes browser-internal pages, the Web Store, and non-web schemes", () => {
  assert.equal(canInjectContentScript("https://x.com/home"), true);
  assert.equal(canInjectContentScript("https://github.com/torvalds"), true);
  assert.equal(canInjectContentScript("http://localhost:3000/wallet"), true);

  assert.equal(canInjectContentScript("chrome://settings"), false);
  assert.equal(canInjectContentScript("chrome://newtab"), false);
  assert.equal(canInjectContentScript("edge://flags"), false);
  assert.equal(canInjectContentScript("about:blank"), false);
  assert.equal(canInjectContentScript("chrome-extension://abc/panel.html"), false);
  assert.equal(canInjectContentScript("https://chrome.google.com/webstore/detail/abc"), false);
  assert.equal(canInjectContentScript("https://chromewebstore.google.com/detail/abc"), false);
  assert.equal(canInjectContentScript("file:///etc/passwd"), false);
  assert.equal(canInjectContentScript("view-source:https://x.com"), false);
  assert.equal(canInjectContentScript(undefined), false);
  assert.equal(canInjectContentScript(""), false);
  assert.equal(canInjectContentScript("not-a-url"), false);
});

test("isFloatingOrbSupportedUrl rejects every page the orb cannot mount on", () => {
  assert.equal(isFloatingOrbSupportedUrl("https://x.com/home"), true);
  assert.equal(isFloatingOrbSupportedUrl("https://github.com/torvalds"), true);
  assert.equal(isFloatingOrbSupportedUrl("https://farcaster.xyz"), true);
  assert.equal(isFloatingOrbSupportedUrl("http://example.com"), true);

  assert.equal(isFloatingOrbSupportedUrl("chrome://newtab/"), false);
  assert.equal(isFloatingOrbSupportedUrl("chrome://settings"), false);
  assert.equal(isFloatingOrbSupportedUrl("about:blank"), false);
  assert.equal(isFloatingOrbSupportedUrl("edge://settings"), false);
  assert.equal(isFloatingOrbSupportedUrl("chrome-extension://abc/panel.html"), false);
  assert.equal(isFloatingOrbSupportedUrl("devtools://anything"), false);
  assert.equal(isFloatingOrbSupportedUrl("file:///etc/passwd"), false);
  assert.equal(isFloatingOrbSupportedUrl("https://chrome.google.com/webstore/detail/abc"), false);
  assert.equal(isFloatingOrbSupportedUrl("https://chromewebstore.google.com/detail/abc"), false);
  assert.equal(isFloatingOrbSupportedUrl("https://fazer.pro/wallet"), false);
  assert.equal(isFloatingOrbSupportedUrl("https://www.fazer.pro/wallet"), false);
  assert.equal(isFloatingOrbSupportedUrl("http://localhost:3000/wallet", "http://localhost:3000"), false);
  assert.equal(isFloatingOrbSupportedUrl("https://x.com/home", "http://localhost:3000"), true);
  assert.equal(isFloatingOrbSupportedUrl(undefined), false);
  assert.equal(isFloatingOrbSupportedUrl(""), false);
  assert.equal(isFloatingOrbSupportedUrl(null), false);
  assert.equal(isFloatingOrbSupportedUrl("not a url"), false);
  assert.equal(isFloatingOrbSupportedUrl(42), false);
});

test("isOpenSidePanelMessage accepts only the exact single-key shape", () => {
  assert.equal(isOpenSidePanelMessage({ type: OPEN_SIDE_PANEL_MESSAGE }), true);
  assert.equal(isOpenSidePanelMessage({ type: OPEN_SIDE_PANEL_MESSAGE, extra: 1 }), false);
  assert.equal(isOpenSidePanelMessage({ type: "fazer/open-side-panel/evil" }), false);
  assert.equal(isOpenSidePanelMessage(null), false);
  assert.equal(isOpenSidePanelMessage("fazer/open-side-panel"), false);
});

test("extension is Side Panel ONLY: no popup.html, no popup.ts, no floating wallet sheet", () => {
  assert.equal(existsSync(new URL("./popup.ts", import.meta.url)), false, "popup.ts must stay deleted");
  assert.equal(existsSync(new URL("../public/popup.html", import.meta.url)), false, "popup.html must stay deleted");

  const manifest = JSON.parse(readFileSync(new URL("../public/manifest.json", import.meta.url), "utf8")) as {
    action?: { default_popup?: string };
    side_panel?: { default_path?: string };
    permissions?: string[];
  };
  assert.equal(manifest.action?.default_popup, undefined, "toolbar icon must delegate directly to Side Panel");
  assert.equal(manifest.side_panel?.default_path, "panel.html");
  assert.ok(manifest.permissions?.includes("sidePanel"));

  const background = readFileSync(new URL("./background.ts", import.meta.url), "utf8");
  assert.ok(background.includes("setPanelBehavior({ openPanelOnActionClick: true })"));
  assert.ok(background.includes('chrome.action.setPopup({ popup: "" })'));
  assert.ok(background.includes("isOpenSidePanelMessage(message)"));
  assert.ok(background.includes("openSidePanelForWindow(windowId"));
  assert.equal(background.includes("broadcastFloatingClose"), false);
  assert.equal(background.includes("popup.html"), false);

  const content = readFileSync(new URL("./content.ts", import.meta.url), "utf8");
  const fnStart = content.indexOf("function openOrbWallet()");
  assert.ok(fnStart > -1, "openOrbWallet exists");
  const fn = content.slice(fnStart, content.indexOf("\n}\n", fnStart));
  assert.ok(fn.includes("OPEN_SIDE_PANEL_MESSAGE"), "pressing the orb opens the Side Panel directly");
  assert.equal(content.includes("openSheet"), false, "in-page floating wallet sheet is removed");
  assert.equal(content.includes("sheetHost"), false, "in-page floating wallet host is removed");
});

test("side-panel opens are enabled, awaited, and logged instead of silently failing", () => {
  const src = readFileSync(new URL("./background.ts", import.meta.url), "utf8");
  assert.ok(src.includes("chrome.sidePanel.setOptions({ enabled: true })"), "panel re-enabled before open");
  assert.ok(src.includes("console.warn(\"[fazer] sidePanel.open failed\""), "open failures are logged");
  assert.ok(!src.includes("chrome.sidePanel.open({ windowId }).catch(() => { })"), "no silent swallows remain");
});

test("settings bridge relays open-side-panel and never re-exposes extension mode switching", () => {
  const bridge = readFileSync(new URL("./settings-bridge.ts", import.meta.url), "utf8");
  assert.ok(bridge.includes("isOpenSidePanelMessage(message)"));
  assert.ok(bridge.includes("OPEN_SIDE_PANEL_MESSAGE"));
  assert.equal(bridge.includes("EXT_MODE_KEY"), false);
  assert.equal(bridge.includes("tellExtensionMode"), false);
});
