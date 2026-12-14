import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  asExtensionMode,
  canInjectContentScript,
  isFloatingOrbSupportedUrl,
  DEFAULT_EXTENSION_MODE,
  EXT_MODE_KEY,
  FLOATING_CLOSE_MESSAGE,
  FLOATING_TOGGLE_MESSAGE,
  isExtensionModeGet,
  isExtensionModeSet,
  isFloatingCloseMessage,
  isFloatingToggleMessage,
  isOpenSidePanelMessage,
  isOrbOpenPopupMessage,
  isPopupOpenedMessage,
  OPEN_SIDE_PANEL_MESSAGE,
  ORB_OPEN_POPUP_MESSAGE,
  POPUP_OPENED_MESSAGE,
  popupPathForMode,
} from "./extension-mode.ts";

test("asExtensionMode defaults to floating and only accepts the two exact modes", () => {
  assert.equal(DEFAULT_EXTENSION_MODE, "floating");
  assert.equal(asExtensionMode("floating"), "floating");
  assert.equal(asExtensionMode("popup"), "popup");
  assert.equal(asExtensionMode(undefined), "floating");
  assert.equal(asExtensionMode(null), "floating");
  assert.equal(asExtensionMode("sidepanel"), "floating");
  assert.equal(asExtensionMode("Popup"), "floating");
  assert.equal(asExtensionMode(42), "floating");
  assert.equal(asExtensionMode({ mode: "popup" }), "floating");
});

test("popupPathForMode clears the action popup in floating mode and restores it in popup mode", () => {
  assert.equal(popupPathForMode("floating"), "");
  assert.equal(popupPathForMode("popup"), "popup.html");
});

test("canInjectContentScript excludes browser-internal pages, the Web Store, and non-web schemes", () => {
  assert.equal(canInjectContentScript("https://x.com/home"), true);
  assert.equal(canInjectContentScript("https://github.com/torvalds"), true);
  assert.equal(canInjectContentScript("http://localhost:3000/wallet"), true);

  assert.equal(canInjectContentScript("chrome://settings"), false);
  assert.equal(canInjectContentScript("chrome://newtab"), false);
  assert.equal(canInjectContentScript("edge://flags"), false);
  assert.equal(canInjectContentScript("about:blank"), false);
  assert.equal(canInjectContentScript("chrome-extension://abc/popup.html"), false);
  assert.equal(canInjectContentScript("https://chrome.google.com/webstore/detail/abc"), false);
  assert.equal(canInjectContentScript("https://chromewebstore.google.com/detail/abc"), false);
  assert.equal(canInjectContentScript("file:///etc/passwd"), false);
  assert.equal(canInjectContentScript("view-source:https://x.com"), false);
  assert.equal(canInjectContentScript(undefined), false);
  assert.equal(canInjectContentScript(""), false);
  assert.equal(canInjectContentScript("not-a-url"), false);
});

test("isFloatingOrbSupportedUrl rejects every page the orb cannot mount on", () => {
  // Normal web pages host the orb: the classifier must stay true for them.
  assert.equal(isFloatingOrbSupportedUrl("https://x.com/home"), true);
  assert.equal(isFloatingOrbSupportedUrl("https://github.com/torvalds"), true);
  assert.equal(isFloatingOrbSupportedUrl("https://farcaster.xyz"), true);
  assert.equal(isFloatingOrbSupportedUrl("http://example.com"), true);

  // Browser-internal pages and non-web schemes can never host a content script.
  assert.equal(isFloatingOrbSupportedUrl("chrome://newtab/"), false);
  assert.equal(isFloatingOrbSupportedUrl("chrome://settings"), false);
  assert.equal(isFloatingOrbSupportedUrl("about:blank"), false);
  assert.equal(isFloatingOrbSupportedUrl("edge://settings"), false);
  assert.equal(isFloatingOrbSupportedUrl("chrome-extension://abc/panel.html"), false);
  assert.equal(isFloatingOrbSupportedUrl("devtools://anything"), false);
  assert.equal(isFloatingOrbSupportedUrl("file:///etc/passwd"), false);

  // The Chrome Web Store is script-blocked despite being plain https.
  assert.equal(isFloatingOrbSupportedUrl("https://chrome.google.com/webstore/detail/abc"), false);
  assert.equal(isFloatingOrbSupportedUrl("https://chromewebstore.google.com/detail/abc"), false);

  // Fazer's own origin suppresses the orb by policy, in production and dev alike.
  assert.equal(isFloatingOrbSupportedUrl("https://fazer.pro/wallet"), false);
  assert.equal(isFloatingOrbSupportedUrl("https://www.fazer.pro/wallet"), false);
  assert.equal(isFloatingOrbSupportedUrl("http://localhost:3000/wallet", "http://localhost:3000"), false);
  // A dev origin must not swallow unrelated pages on the same scheme.
  assert.equal(isFloatingOrbSupportedUrl("https://x.com/home", "http://localhost:3000"), true);

  // Inside chrome.action.onClicked an empty or unreadable URL positively means a restricted
  // page, because the click itself is the activeTab grant on every normal page.
  assert.equal(isFloatingOrbSupportedUrl(undefined), false);
  assert.equal(isFloatingOrbSupportedUrl(""), false);
  assert.equal(isFloatingOrbSupportedUrl(null), false);
  assert.equal(isFloatingOrbSupportedUrl("not a url"), false);
  assert.equal(isFloatingOrbSupportedUrl(42), false);
});

test("message validators accept only exact single-key shapes", () => {
  assert.equal(isOpenSidePanelMessage({ type: OPEN_SIDE_PANEL_MESSAGE }), true);
  assert.equal(isOpenSidePanelMessage({ type: OPEN_SIDE_PANEL_MESSAGE, extra: 1 }), false);
  assert.equal(isOpenSidePanelMessage({ type: "fazer/open-side-panel/evil" }), false);
  assert.equal(isOpenSidePanelMessage(null), false);
  assert.equal(isOpenSidePanelMessage("fazer/open-side-panel"), false);

  assert.equal(isFloatingToggleMessage({ type: FLOATING_TOGGLE_MESSAGE }), true);
  assert.equal(isFloatingToggleMessage({ type: FLOATING_CLOSE_MESSAGE }), false);
  assert.equal(isFloatingCloseMessage({ type: FLOATING_CLOSE_MESSAGE }), true);
  assert.equal(isFloatingCloseMessage({ type: FLOATING_CLOSE_MESSAGE, callId: "x" }), false);

  assert.equal(isOrbOpenPopupMessage({ type: ORB_OPEN_POPUP_MESSAGE }), true);
  assert.equal(isOrbOpenPopupMessage({ type: ORB_OPEN_POPUP_MESSAGE, url: "https://evil.example" }), false);

  assert.equal(isPopupOpenedMessage({ type: POPUP_OPENED_MESSAGE }), true);
  assert.equal(isPopupOpenedMessage({}), false);
});

test("extension mode settings messages validate mode values strictly", () => {
  assert.equal(isExtensionModeGet({ type: "fazer/extension-mode/get" }), true);
  assert.equal(isExtensionModeGet({ type: "fazer/extension-mode/get", mode: "popup" }), false);

  assert.equal(isExtensionModeSet({ type: "fazer/extension-mode/set", mode: "popup" }), true);
  assert.equal(isExtensionModeSet({ type: "fazer/extension-mode/set", mode: "floating" }), true);
  assert.equal(isExtensionModeSet({ type: "fazer/extension-mode/set", mode: "sidepanel" }), false);
  assert.equal(isExtensionModeSet({ type: "fazer/extension-mode/set" }), false);
  assert.equal(isExtensionModeSet({ type: "fazer/extension-mode/set", mode: "popup", extra: true }), false);
});

test("the worker owns mode application: setPopup follows the mode and switching to popup closes sheets", () => {
  const background = readFileSync(new URL("./background.ts", import.meta.url), "utf8");
  // Mode-aware startup: the action popup is never pinned to one fixed value again.
  assert.ok(background.includes("applyExtensionMode"), "the worker applies the mode");
  assert.ok(background.includes("popupPathForMode(mode)"), "the action popup follows the mode");
  assert.ok(background.includes("readExtensionMode().then((mode) => applyExtensionMode(mode))"), "startup re-applies the persisted mode");
  assert.ok(
    background.includes("applyExtensionMode(asExtensionMode(changes[EXT_MODE_KEY].newValue), { closeFloating: true })"),
    "a mode switch closes open floating sheets",
  );
  assert.ok(background.includes("void broadcastFloatingClose()"), "popup mode closes the floating surface");
  assert.ok(background.includes("setPanelBehavior({ openPanelOnActionClick: false })"), "panel-on-action-click stays pinned off");
  assert.equal(background.includes("openPanelOnActionClick: true"), false, "the panel never hijacks the toolbar icon");
  assert.ok(background.includes('chrome.storage.local.remove("openIn")'), "the dead preference key is dropped");
});

test("the toolbar click in floating mode toggles the sheet through the content script with a side-panel fallback", () => {
  const background = readFileSync(new URL("./background.ts", import.meta.url), "utf8");
  const handlerStart = background.indexOf("async function handleToolbarActionClick");
  assert.ok(handlerStart > -1, "the toolbar click handler exists");
  const handler = background.slice(handlerStart, background.indexOf("\n}\n", handlerStart));
  assert.ok(handler.includes('await readExtensionMode()) !== "floating"'), "the handler is a no-op outside floating mode");
  assert.ok(handler.includes("canInjectContentScript(tab.url)"), "restricted pages skip the content-script probe");
  assert.ok(handler.includes("FLOATING_TOGGLE_MESSAGE"), "the tab is asked to toggle its sheet");
  assert.ok(handler.includes("openSidePanelForWindow(tab.windowId"), "failure falls back to the side panel");
  assert.ok(background.includes("chrome.action.onClicked.addListener"), "the worker listens for the cleared-popup click");
});

test("the click listener classifies synchronously before any await so the gesture survives", () => {
  const background = readFileSync(new URL("./background.ts", import.meta.url), "utf8");
  const listenerStart = background.indexOf("chrome.action.onClicked.addListener");
  assert.ok(listenerStart > -1, "the click listener exists");
  const listener = background.slice(listenerStart, background.indexOf("\n});", listenerStart));
  const classifierAt = listener.indexOf("isFloatingOrbSupportedUrl(tab.url");
  assert.ok(classifierAt > -1, "the synchronous classifier gates the click");
  const beforeClassifier = listener
    .slice(0, classifierAt)
    .split("\n")
    .map((line) => line.replace(/\/\/.*$/, ""))
    .join("\n");
  assert.ok(!/\bawait\b/.test(beforeClassifier), "no await may precede the classifier: the gesture dies across extension-API hops");
  assert.ok(listener.indexOf("openSidePanelForWindow(tab.windowId") > classifierAt, "unsupported pages open the side panel in the click task");
  assert.ok(listener.indexOf("void handleToolbarActionClick(tab)") > classifierAt, "supported pages keep the probe-driven toggle");
});

test("the activeTab permission is declared so tab.url is contractually visible in the click event", () => {
  const manifest = JSON.parse(readFileSync(new URL("../public/manifest.json", import.meta.url), "utf8"));
  assert.ok(manifest.permissions.includes("activeTab"), "activeTab is declared");
  assert.equal(manifest.permissions.includes("tabs"), false, "the broad tabs permission stays out");
});

test("the orb press in popup mode opens the toolbar popup through the worker, never the sheet", () => {
  const content = readFileSync(new URL("./content.ts", import.meta.url), "utf8");
  const fnStart = content.indexOf("function openOrbWallet()");
  assert.ok(fnStart > -1, "openOrbWallet exists");
  const fnEnd = content.indexOf("\n}\n", fnStart);
  const fn = content.slice(fnStart, fnEnd);
  assert.ok(fn.includes('extensionMode === "popup"'), "the orb branches on the display mode");
  assert.ok(fn.includes("ORB_OPEN_POPUP_MESSAGE"), "popup mode delegates the press to the worker");
  assert.ok(fn.includes("openSheet()"), "floating mode still opens the in-page sheet");
  assert.ok(fn.includes("closeSheet()"), "floating mode still closes an open sheet");
  // The popup branch returns before any sheet logic: the two surfaces can never coexist from one press.
  const popupBranch = fn.indexOf('extensionMode === "popup"');
  const sheetOpen = fn.indexOf("openSheet()");
  assert.ok(popupBranch < sheetOpen, "the popup branch comes first");
  assert.ok(fn.slice(popupBranch, sheetOpen).includes("return"), "the popup branch never falls through to the sheet");

  const background = readFileSync(new URL("./background.ts", import.meta.url), "utf8");
  assert.ok(background.includes("chrome.action.openPopup()"), "the worker opens the popup programmatically");
  const openFn = background.slice(
    background.indexOf("async function openPopupForOrbPress"),
    background.indexOf("\n}\n", background.indexOf("async function openPopupForOrbPress")),
  );
  assert.ok(openFn.includes('await readExtensionMode()) !== "popup"'), "popup opening is rejected outside popup mode");
  assert.ok(openFn.includes("openSidePanelForWindow(senderWindowId"), "a blocked openPopup falls back to the side panel");
});

test("surface exclusivity: popup opening closes sheets, switching to floating closes the popup", () => {
  const background = readFileSync(new URL("./background.ts", import.meta.url), "utf8");
  const popup = readFileSync(new URL("./popup.ts", import.meta.url), "utf8");
  const content = readFileSync(new URL("./content.ts", import.meta.url), "utf8");

  assert.ok(popup.includes("POPUP_OPENED_MESSAGE"), "the popup announces every open");
  assert.ok(
    popup.includes('asExtensionMode(changes[EXT_MODE_KEY].newValue) === "floating"'),
    "the popup watches the mode",
  );
  assert.ok(popup.includes("window.close()"), "the popup closes itself when the mode flips to floating");

  assert.ok(content.includes("isFloatingCloseMessage(message)"), "content scripts listen for the close broadcast");
  assert.ok(content.includes('extensionMode === "popup") closeSheet()'), "an open sheet closes the moment popup mode starts");
});

test("side-panel opens are enabled, awaited, and logged instead of silently failing", () => {
  const src = readFileSync(new URL("./background.ts", import.meta.url), "utf8");
  assert.ok(src.includes("chrome.sidePanel.setOptions({ enabled: true })"), "panel re-enabled before open");
  assert.ok(src.includes("console.warn(\"[fazer] sidePanel.open failed\""), "open failures are logged");
  assert.ok(!src.includes("chrome.sidePanel.open({ windowId }).catch(() => { })"), "no silent swallows remain");
});

test("the toolbar click while the side panel is open closes it and nothing else", () => {
  const src = readFileSync(new URL("./background.ts", import.meta.url), "utf8");
  assert.ok(src.includes("async function closeOpenSidePanels"), "the close helper exists");
  assert.ok(src.includes('setOptions({ enabled: false })'), "disabling drops the open panel document");
  const closeFn = src.slice(src.indexOf("async function hasOpenSidePanel"), src.indexOf("async function handleToolbarActionClick"));
  assert.ok(closeFn.includes("SIDE_PANEL"), "open panels are detected through runtime.getContexts");
  const enableAfterDisable = closeFn.indexOf("enabled: false") < closeFn.indexOf("enabled: true");
  assert.ok(enableAfterDisable, "the feature is re-enabled after the drop so later opens still work");
  const handler = src.slice(src.indexOf("async function handleToolbarActionClick"), src.indexOf("async function syncActionPopupForTab"));
  assert.ok(handler.includes("if (await closeOpenSidePanels()) return"), "an open panel eats the click before any surface opens");
  const toggleIdx = handler.indexOf("closeOpenSidePanels");
  const floatingIdx = handler.indexOf("FLOATING_TOGGLE_MESSAGE");
  assert.ok(toggleIdx > -1 && floatingIdx > -1 && toggleIdx < floatingIdx, "the panel close is checked before the floating toggle");
});

test("the popup never loads the framed website when its click was the panel's toggle-off", () => {
  const popup = readFileSync(new URL("./popup.ts", import.meta.url), "utf8");
  assert.ok(popup.includes("SIDE_PANEL"), "the popup checks for an open side panel before loading");
  const checkIdx = popup.indexOf('contextTypes: ["SIDE_PANEL"]');
  const loadIdx = popup.indexOf("panelUrl(WEB_ORIGIN, { view: \"wallet\" }");
  assert.ok(checkIdx > -1 && loadIdx > -1 && checkIdx < loadIdx, "the panel check runs before the frame ever loads");
  assert.ok(popup.includes("window.close()"), "the popup closes itself after closing the panel");
});

test("opening the side panel closes floating sheets so wallet surfaces never stack", () => {
  const src = readFileSync(new URL("./background.ts", import.meta.url), "utf8");
  const openFn = src.slice(src.indexOf("async function openSidePanelForWindow"), src.indexOf("async function hasOpenSidePanel"));
  assert.ok(openFn.includes("broadcastFloatingClose()"), "no floating sheet survives beside the panel");
});

test("the toolbar click on fazer.pro opens the top popup in both modes, never the side panel", () => {
  const src = readFileSync(new URL("./background.ts", import.meta.url), "utf8");
  const handler = src.slice(src.indexOf("async function handleToolbarActionClick"), src.indexOf("async function syncActionPopupForTab"));
  assert.ok(!handler.includes("toolbar-click-on-web-origin"), "no side-panel short-circuit for web-origin clicks");
  assert.ok(!handler.includes("isWebOriginUrl(tab.url)"), "web-origin clicks never reach special side-panel logic");
  // Per-tab popup sync points at popup.html on the web origin in both modes, so the browser
  // itself opens the top wallet popup - the side panel never squeezes fazer.pro into mobile layout.
  assert.ok(src.includes("isWebOriginUrl(url) ? \"popup.html\" : popupPathForMode"), "per-tab popup is popup.html on the web origin");
  assert.ok(src.includes("chrome.tabs.onUpdated.addListener"), "tab updates re-sync the popup");
  assert.ok(src.includes("chrome.tabs.onActivated.addListener"), "tab activations re-sync the popup");
});

test("the side-panel relay reaches the worker from extension frames only as an exact shape", () => {
  const bridge = readFileSync(new URL("./settings-bridge.ts", import.meta.url), "utf8");
  assert.ok(bridge.includes("isOpenSidePanelMessage(message)"), "the frame validates the exact relay shape");
  assert.ok(bridge.includes("OPEN_SIDE_PANEL_MESSAGE"), "the frame relays it to the worker");

  const background = readFileSync(new URL("./background.ts", import.meta.url), "utf8");
  assert.ok(background.includes("isOpenSidePanelMessage(message)"), "the worker validates the relay");
  const relay = background.slice(
    background.indexOf("if (isOpenSidePanelMessage(message))"),
    background.indexOf("if (type === ORB_OPEN_URL_MESSAGE)"),
  );
  assert.ok(relay.includes("openSidePanelForWindow(windowId"), "the worker opens the side panel");
  assert.ok(relay.includes("broadcastFloatingClose()"), "every open sheet closes once the panel is the wallet surface");

  const popup = readFileSync(new URL("./popup.ts", import.meta.url), "utf8");
  assert.ok(popup.includes("isOpenSidePanelMessage(event.data)"), "the popup listens for the same press");
  assert.ok(popup.includes("chrome.sidePanel\n      .open({ windowId: currentWindowId })") || popup.includes("chrome.sidePanel.open({ windowId:"), "the popup opens the side panel synchronously inside the user gesture");
  assert.ok(popup.includes(".then(() => window.close())"), "the popup closes itself only after sidePanel.open resolves");
});
