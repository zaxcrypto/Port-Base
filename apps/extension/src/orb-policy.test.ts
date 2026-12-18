import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DEFAULT_ORB_MATCHES } from "./orb-sites.ts";
import { test } from "node:test";
import {
  anyPollingRelevantTab,
  createOrbIdleController,
  isPollingRelevantTabUrl,
  isXHost,
  ORB_IDLE_DIM_MS,
  ORB_IDLE_OPACITY,
  shouldMountFloatingOrb,
} from "./orb-policy.ts";

test("shouldMountFloatingOrb allows top-level web pages and excludes Fazer origins, iframes, and browser internals", () => {
  assert.equal(shouldMountFloatingOrb("https://google.com/search?q=usdc", true, "https://fazer.pro"), true);
  assert.equal(shouldMountFloatingOrb("https://github.com/torvalds", true, "https://fazer.pro"), true);
  assert.equal(shouldMountFloatingOrb("https://x.com/home", true, "https://fazer.pro"), true);
  assert.equal(shouldMountFloatingOrb("http://example.org/app", true, "https://fazer.pro"), true);

  assert.equal(shouldMountFloatingOrb("https://fazer.pro/wallet", true, "https://fazer.pro"), false);
  assert.equal(shouldMountFloatingOrb("https://app.fazer.pro/send", true, "https://fazer.pro"), false);
  assert.equal(shouldMountFloatingOrb("http://localhost:3000/wallet", true, "http://localhost:3000"), false);
  assert.equal(shouldMountFloatingOrb("https://google.com", false, "https://fazer.pro"), false);
  assert.equal(shouldMountFloatingOrb("chrome://settings", true, "https://fazer.pro"), false);
  assert.equal(shouldMountFloatingOrb("edge://flags", true, "https://fazer.pro"), false);
  assert.equal(shouldMountFloatingOrb("about:blank", true, "https://fazer.pro"), false);
});

test("isXHost and extension registration scope X DOM injection strictly to X", () => {
  assert.equal(isXHost("x.com"), true);
  assert.equal(isXHost("mobile.x.com"), true);
  assert.equal(isXHost("twitter.com"), true);
  assert.equal(isXHost("github.com"), false);
  assert.equal(isXHost("google.com"), false);

  const manifest = JSON.parse(readFileSync(new URL("../public/manifest.json", import.meta.url), "utf8"));
  const globalEntry = manifest.content_scripts.find((entry: { js: string[] }) => entry.js.includes("content.js"));
  assert.deepEqual(globalEntry.matches, [...DEFAULT_ORB_MATCHES]);
  assert.equal(globalEntry.all_frames, false);
  assert.deepEqual(manifest.web_accessible_resources[0].matches, [...DEFAULT_ORB_MATCHES]);

  const content = readFileSync(new URL("./content.ts", import.meta.url), "utf8");
  assert.ok(content.includes("payButtonFor(X_SITE, teardown"));
  assert.ok(content.includes("onBeforeOpen: closeSheet"));;
  assert.ok(content.includes("observer.observe(document.documentElement, { childList: true, subtree: true })"));
  assert.ok(content.includes('themeObserver.observe(document.body, { attributes: true, attributeFilter: ["style", "class"] })'));
  // Re-observing the same target with one observer would replace the childList registration.
  assert.ok(!content.includes('observer.observe(document.documentElement, { attributes: true'));
  // Activity state never sits on the page-visible host: the orb dims through the button inside
  // its closed shadow tree, so a host page cannot observe call/notification timing on attributes.
  assert.ok(content.includes("button[data-idle] { opacity: 0.5; }"));
  assert.ok(!content.includes(":host([data-idle])"), "host never carries activity state");
  assert.ok(!content.includes(":host([data-call])"), "host never carries call state");
  assert.ok(!content.includes(":host([data-notify])"), "host never carries notify state");
  assert.ok(!content.includes(":host([data-attention])"), "host never carries attention state");
  assert.ok(!content.includes(":host([data-opened])"), "host never carries opened state");
  assert.ok(!content.includes(":host([data-blink])"), "host never carries blink state");
  assert.ok(!content.includes(":host([data-stack])"), "host never carries stack state");
  assert.ok(content.includes("transition: opacity 250ms ease"));
});

test("isPollingRelevantTabUrl matches X, Twitter, fazer.pro, localhost, and the web origin only", () => {
  assert.equal(isPollingRelevantTabUrl("https://x.com/home", "https://fazer.pro"), true);
  assert.equal(isPollingRelevantTabUrl("https://mobile.x.com/i/notifications", "https://fazer.pro"), true);
  assert.equal(isPollingRelevantTabUrl("https://twitter.com/alice", "https://fazer.pro"), true);
  assert.equal(isPollingRelevantTabUrl("https://fazer.pro/wallet", "https://fazer.pro"), true);
  assert.equal(isPollingRelevantTabUrl("https://app.fazer.pro/send", "https://fazer.pro"), true);
  assert.equal(isPollingRelevantTabUrl("http://localhost:3000/wallet", "http://localhost:3000"), true);
  assert.equal(isPollingRelevantTabUrl("http://127.0.0.1:3000/wallet", "https://fazer.pro"), true);

  assert.equal(isPollingRelevantTabUrl("https://google.com/search", "https://fazer.pro"), false);
  assert.equal(isPollingRelevantTabUrl("https://github.com/torvalds", "https://fazer.pro"), false);
  assert.equal(isPollingRelevantTabUrl("https://notx.com.evil.example", "https://fazer.pro"), false);
  assert.equal(isPollingRelevantTabUrl("https://fazer.pro.evil.example", "https://fazer.pro"), false);
  assert.equal(isPollingRelevantTabUrl("chrome://extensions", "https://fazer.pro"), false);
  assert.equal(isPollingRelevantTabUrl("about:blank", "https://fazer.pro"), false);
  assert.equal(isPollingRelevantTabUrl("not-a-url", "https://fazer.pro"), false);
});

test("anyPollingRelevantTab fails open on hidden URLs so notifications are never missed", () => {
  assert.equal(anyPollingRelevantTab([], "https://fazer.pro"), false);
  assert.equal(anyPollingRelevantTab([{ url: "https://google.com" }], "https://fazer.pro"), false);
  assert.equal(anyPollingRelevantTab([{ url: "https://google.com" }, { url: "https://x.com/home" }], "https://fazer.pro"), true);
  // Chrome redacts tab.url without host access: fail open rather than silently pausing alerts.
  assert.equal(anyPollingRelevantTab([{ url: "https://google.com" }, {}], "https://fazer.pro"), true);
  assert.equal(anyPollingRelevantTab([{ url: "" }], "https://fazer.pro"), true);
});

test("createOrbIdleController dims to 50% opacity after 10s idle and restores on hover, focus, click, or open", (t) => {
  const timers = new Map<number, { fn: () => void; ms: number }>();
  let seq = 0;
  const events: boolean[] = [];

  t.mock.method(globalThis, "setTimeout", (fn: () => void, ms = 0) => {
    const id = ++seq;
    timers.set(id, { fn, ms });
    return id;
  });
  t.mock.method(globalThis, "clearTimeout", (id: number) => {
    timers.delete(id);
  });

  assert.equal(ORB_IDLE_DIM_MS, 10_000);
  assert.equal(ORB_IDLE_OPACITY, 0.5);

  const ctrl = createOrbIdleController({
    onDimChange: (dimmed) => events.push(dimmed),
  });
  ctrl.start();
  assert.equal(ctrl.isDimmed(), false);
  assert.deepEqual(events, [false]);
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].ms, 10_000);

  // Fires 10s timer -> dimmed to 0.5.
  const firstTimer = [...timers.entries()][0];
  timers.delete(firstTimer[0]);
  firstTimer[1].fn();
  assert.equal(ctrl.isDimmed(), true);
  assert.deepEqual(events, [false, true]);

  // Hover restores 100% opacity and clears timer.
  ctrl.setHovered(true);
  assert.equal(ctrl.isDimmed(), false);
  assert.equal(timers.size, 0);

  // Mouseleave restarts 10s timer; fire it -> dimmed to 0.5.
  ctrl.setHovered(false);
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].ms, 10_000);
  const secondTimer = [...timers.entries()][0];
  timers.delete(secondTimer[0]);
  secondTimer[1].fn();
  assert.equal(ctrl.isDimmed(), true);

  // Pointer focus (focusVisible: false, e.g. popup/MetaMask close restoring OS focus) must NOT wake dimmed orb or block re-dimming.
  ctrl.setFocused(true, { focusVisible: false });
  assert.equal(ctrl.isDimmed(), true);

  // Keyboard focus (focusVisible: true) wakes the dimmed orb, then blur restarts timer.
  ctrl.setFocused(true, { focusVisible: true });
  assert.equal(ctrl.isDimmed(), false);
  ctrl.setFocused(false);
  assert.equal(timers.size, 1);

  // Click / interaction clears dimmed state and restarts timer; panel open pauses dimming.
  const thirdTimer = [...timers.entries()][0];
  timers.delete(thirdTimer[0]);
  thirdTimer[1].fn();
  assert.equal(ctrl.isDimmed(), true);
  ctrl.notifyInteraction();
  assert.equal(ctrl.isDimmed(), false);
  assert.equal(timers.size, 1);

  ctrl.setPanelOpen(true);
  assert.equal(ctrl.isDimmed(), false);
  assert.equal(timers.size, 0);

  ctrl.setPanelOpen(false);
  assert.equal(timers.size, 1);

  ctrl.teardown();
  assert.equal(timers.size, 0);
});

test("the orb never carries a wallet surface of its own outside the display mode routing", () => {
  // The display mode (extension-mode.ts) owns which surface opens: the orb either toggles the
  // in-page sheet (floating) or delegates to the worker's popup path (popup). No third surface,
  // no host-site exception, and no leftover pre-mode wallet protocol may reappear.
  const content = readFileSync(new URL("./content.ts", import.meta.url), "utf8");
  const background = readFileSync(new URL("./background.ts", import.meta.url), "utf8");
  const messages = readFileSync(new URL("./messages.ts", import.meta.url), "utf8");
  const policy = readFileSync(new URL("./orb-policy.ts", import.meta.url), "utf8");

  for (const [name, src] of [["content.ts", content], ["background.ts", background], ["orb-policy.ts", policy]] as const) {
    assert.equal(src.includes("resolveOrbWalletAction"), false, `${name} keeps no orb action resolver`);
    assert.equal(src.includes("fazer/wallet"), false, `${name} keeps no orb-to-background wallet message`);
    assert.equal(src.includes("canEmbedSheet"), false, `${name} keeps no embed-eligibility fallback`);
  }
  assert.equal(messages.includes("fazer/wallet"), false, "the wallet message type is gone from the protocol");
  assert.equal(messages.includes("openIn"), false, "no open-in preference survives in the protocol");
  assert.equal(messages.includes("OPEN_IN"), false, "no open-in storage key survives in the protocol");
});

test("the orb click in floating mode toggles the in-page sheet, with no host-site allowlist gating it", () => {
  const content = readFileSync(new URL("./content.ts", import.meta.url), "utf8");
  const fnStart = content.indexOf("function openOrbWallet()");
  assert.ok(fnStart > -1, "openOrbWallet exists");
  const fnEnd = content.indexOf("\n}\n", fnStart);
  assert.ok(fnEnd > fnStart, "openOrbWallet has a body");
  const fn = content.slice(fnStart, fnEnd);
  // The floating-mode action is the sheet toggle: open when closed, close when open.
  assert.ok(fn.includes("openSheet()"), "the orb opens the in-page sheet");
  assert.ok(fn.includes("closeSheet()"), "the orb closes an open sheet");
  // The sheet mounts on every web page: no host-origin allowlist may gate the click or the mount.
  assert.equal(content.includes("ALLOWED_EMBED_ORIGINS"), false, "no host allowlist gates the wallet sheet");
  // The sheet iframe is the extension's own page, which no host CSP can block.
  assert.ok(content.includes('extensionUrl(`float.html'), "the sheet frames the extension page");
});

test("the mic permission helper never borrows the toolbar wallet popup", () => {
  const background = readFileSync(new URL("./background.ts", import.meta.url), "utf8");
  const popupRegion = background.slice(
    background.indexOf("async function openMicPermissionHelper"),
    background.indexOf("/**\n * Silent accept"),
  );
  assert.ok(popupRegion.includes("chrome.tabs.create"), "the mic helper uses a normal browser tab");
  assert.ok(popupRegion.includes('chrome.runtime.getURL("mic-permission.html")'), "the helper is the extension mic permission page");
  assert.equal(popupRegion.includes('type: "popup"'), false, "the mic helper never opens a 420x280 popup window");
  assert.equal(popupRegion.includes("popup.html"), false, "the helper never opens the toolbar wallet popup");
});

test("sticky panel-era action state stays pinned off and the dead open-in key is dropped", () => {
  // chrome.action.setPopup and setPanelBehavior persist across sessions, so a user who once picked
  // the side panel through the removed preference would keep it forever without this enforcement.
  // The action popup itself now follows the display mode on every startup instead of a fixed pin.
  const background = readFileSync(new URL("./background.ts", import.meta.url), "utf8");
  assert.ok(
    background.includes("setPanelBehavior({ openPanelOnActionClick: false })"),
    "panel-on-action-click is pinned off",
  );
  assert.equal(background.includes("openPanelOnActionClick: true"), false, "the panel never hijacks the toolbar icon");
  assert.ok(background.includes('chrome.storage.local.remove("openIn")'), "the dead preference key is dropped");
  assert.ok(
    background.includes("readExtensionMode().then((mode) => applyExtensionMode(mode))"),
    "the persisted display mode is re-applied on every startup",
  );
});
