import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  createPayModal,
  PAY_MODAL_READY_TIMEOUT_MS,
  PAY_MODAL_SLOW_MS,
  PAY_MODAL_STATUS_STEP_MS,
  payModalStatusSteps,
  preconnectWebOrigin,
} from "./pay-modal.ts";
import { BRAND_PALETTES, FAZER_BRAND_BLUE, FAZER_LOGO_PALETTE, FAZER_MARK_PATH } from "./brand.ts";
import { FAZER_READY, panelUrl } from "./messages.ts";

class ElementFixture {
  attrs = new Map<string, string>();
  listeners = new Map<string, (event: unknown) => void>();
  dataset = {};
  style = { overflow: "auto" };
  className = "";
  textContent = "";
  offsetHeight = 680;
  children: ElementFixture[] = [];
  append(...children: ElementFixture[]) { this.children.push(...children); }
  attachShadow() { const root = new ElementFixture(); this.children.push(root); return Object.assign(root, { host: this }); }
  setAttribute(key: string, value: string) { this.attrs.set(key, value); }
  removeAttribute(key: string) { this.attrs.delete(key); }
  hasAttribute(key: string) { return this.attrs.has(key); }
  addEventListener(key: string, listener: (event: unknown) => void) { this.listeners.set(key, listener); }
  removeEventListener(key: string, listener: (event: unknown) => void) {
    if (this.listeners.get(key) === listener) this.listeners.delete(key);
  }
  remove() { }
}

for (const reduced of [false, true]) test(`pay sheet clears resting transforms and cancels opening work on close (reduced=${reduced})`, (t) => {
  const elements: ElementFixture[] = [];
  const frames = new Map<number, () => void>();
  const timers = new Map<number, () => void>();
  let sequence = 0;
  const root = new ElementFixture();
  const globals: Record<string, unknown> = {
    WEB_ORIGIN: "https://fazer.pro",
    window: new ElementFixture(),
    document: { documentElement: root, createElement: () => { const element = new ElementFixture(); elements.push(element); return element; } },
    chrome: { runtime: { id: "fixture", getURL: (path: string) => `chrome-extension://fixture/${path}` }, storage: { local: { get: async () => ({}) }, onChanged: { addListener() { }, removeListener() { } } } },
    matchMedia: () => ({ matches: reduced }),
    requestAnimationFrame: (callback: () => void) => { frames.set(++sequence, callback); return sequence; },
    cancelAnimationFrame: (id: number) => frames.delete(id),
    setTimeout: (callback: () => void) => { timers.set(++sequence, callback); return sequence; },
    clearTimeout: (id: number) => timers.delete(id),
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => { if (previous) Object.defineProperty(globalThis, key, previous); else Reflect.deleteProperty(globalThis, key); });
  }
  const modal = createPayModal();
  modal.open({ platform: "x", handle: "jack" });
  while (frames.size) { const queued = [...frames.values()]; frames.clear(); queued.forEach((callback) => callback()); }
  const host = elements[0];
  const card = elements.find((element) => element.className === "card")!;
  assert.equal(host.hasAttribute("data-open"), true);
  if (!reduced) {
    assert.equal(host.hasAttribute("data-settled"), false);
    card.listeners.get("transitionend")?.({ target: card, propertyName: "opacity" });
    assert.equal(host.hasAttribute("data-settled"), false);
    card.listeners.get("transitionend")?.({ target: card, propertyName: "transform" });
  }
  assert.equal(host.hasAttribute("data-settled"), true);
  modal.close();
  assert.equal(modal.isOpen(), false);
  if (!reduced) {
    assert.equal(host.hasAttribute("data-settled"), false);
    assert.equal(host.hasAttribute("data-closing"), true);
  }
  modal.teardown();
  assert.equal(root.style.overflow, "auto");
  assert.equal(timers.size, 0);
});

test("the settled sheet and ready loader leave no compositing overlay above the iframe", () => {
  const modal = readFileSync(new URL("./pay-modal.ts", import.meta.url), "utf8");
  const boot = readFileSync(new URL("../public/boot.css", import.meta.url), "utf8");
  assert.match(modal, /:host\(\[data-open\]\[data-settled\]\) \.card \{ transform: none; will-change: auto; \}/);
  assert.match(boot, /body\.ready \.boot\s*\{\s*display: none;/);
});

test("non-reduced-motion modal settles cleanly via 440ms fallback timer if transitionend never fires", (t) => {
  const elements: ElementFixture[] = [];
  const frames = new Map<number, () => void>();
  const timers = new Map<number, { callback: () => void; ms: number }>();
  let sequence = 0;
  const root = new ElementFixture();
  const globals: Record<string, unknown> = {
    WEB_ORIGIN: "https://fazer.pro",
    window: new ElementFixture(),
    document: { documentElement: root, createElement: () => { const element = new ElementFixture(); elements.push(element); return element; } },
    chrome: { runtime: { id: "fixture", getURL: (path: string) => `chrome-extension://fixture/${path}` }, storage: { local: { get: async () => ({}) }, onChanged: { addListener() { }, removeListener() { } } } },
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: (callback: () => void) => { frames.set(++sequence, callback); return sequence; },
    cancelAnimationFrame: (id: number) => frames.delete(id),
    setTimeout: (callback: () => void, ms = 0) => { timers.set(++sequence, { callback, ms }); return sequence; },
    clearTimeout: (id: number) => timers.delete(id),
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => { if (previous) Object.defineProperty(globalThis, key, previous); else Reflect.deleteProperty(globalThis, key); });
  }
  const modal = createPayModal();
  modal.open({ platform: "x", handle: "jack" });
  while (frames.size) { const queued = [...frames.values()]; frames.clear(); queued.forEach((callback) => callback()); }
  const host = elements[0];
  assert.equal(host.hasAttribute("data-open"), true);
  assert.equal(host.hasAttribute("data-settled"), false);
  const settleEntry = [...timers.entries()].find(([, entry]) => entry.ms === 440);
  assert.ok(settleEntry);
  timers.delete(settleEntry[0]);
  settleEntry[1].callback();
  assert.equal(host.hasAttribute("data-settled"), true);
  modal.teardown();
  assert.equal(root.style.overflow, "auto");
  assert.equal(timers.size, 0);
});

test("payModalStatusSteps builds clean status labels without emojis or em/en dashes", () => {
  const withHandle = payModalStatusSteps("BuildWithBeast");
  assert.deepEqual(withHandle, ["Verifying @BuildWithBeast...", "Checking wallet session...", "Almost complete..."]);
  const generic = payModalStatusSteps(null);
  assert.deepEqual(generic, ["Preparing Fazer...", "Checking wallet session...", "Almost complete..."]);
  // Email recipients stand alone rather than doubling the @.
  assert.deepEqual(payModalStatusSteps("yashar@encode.club")[0], "Verifying yashar@encode.club...");
  for (const line of [...withHandle, ...generic]) {
    assert.doesNotMatch(line, /[\u2013\u2014]/);
  }
});

test("pay modal animates status progression and clears splash immediately on fazer/ready", (t) => {
  const elements: ElementFixture[] = [];
  const frames = new Map<number, () => void>();
  const timers = new Map<number, { callback: () => void; ms: number }>();
  let sequence = 0;
  const root = new ElementFixture();
  const win = new ElementFixture();
  const globals: Record<string, unknown> = {
    WEB_ORIGIN: "https://fazer.pro",
    window: win,
    document: { documentElement: root, createElement: () => { const element = new ElementFixture(); elements.push(element); return element; } },
    chrome: { runtime: { id: "fixture", getURL: (path: string) => `chrome-extension://fixture/${path}` }, storage: { local: { get: async () => ({}) }, onChanged: { addListener() { }, removeListener() { } } } },
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: (callback: () => void) => { frames.set(++sequence, callback); return sequence; },
    cancelAnimationFrame: (id: number) => frames.delete(id),
    setTimeout: (callback: () => void, ms = 0) => { timers.set(++sequence, { callback, ms }); return sequence; },
    clearTimeout: (id: number) => timers.delete(id),
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => { if (previous) Object.defineProperty(globalThis, key, previous); else Reflect.deleteProperty(globalThis, key); });
  }
  const modal = createPayModal();
  modal.open({ platform: "x", handle: "BuildWithBeast" });
  const host = elements[0];
  const statusEl = elements.find((el) => el.className === "splash-status")!;
  const iframeEl = elements.find((el) => el.hasAttribute("allow")) as ElementFixture & { contentWindow?: unknown };
  iframeEl.contentWindow = {};
  assert.equal(statusEl.textContent, "Verifying @BuildWithBeast...");
  const step1 = [...timers.entries()].find(([, entry]) => entry.ms === PAY_MODAL_STATUS_STEP_MS)!;
  timers.delete(step1[0]);
  step1[1].callback();
  assert.equal(statusEl.hasAttribute("data-switching"), true);
  const swap1 = [...timers.entries()].find(([, entry]) => entry.ms === 180)!;
  timers.delete(swap1[0]);
  swap1[1].callback();
  assert.equal(statusEl.textContent, "Checking wallet session...");
  assert.equal(statusEl.hasAttribute("data-switching"), false);

  const onMessage = win.listeners.get("message");
  assert.ok(onMessage);
  onMessage({
    source: {},
    origin: "chrome-extension://fixture",
    data: { type: FAZER_READY },
  });
  onMessage({
    source: iframeEl.contentWindow,
    origin: "https://x.com",
    data: { type: FAZER_READY },
  });
  onMessage({
    source: iframeEl.contentWindow,
    origin: "null",
    data: { type: FAZER_READY },
  });
  assert.equal(host.hasAttribute("data-ready"), false);
  onMessage({
    source: iframeEl.contentWindow,
    origin: "chrome-extension://fixture",
    data: { type: FAZER_READY },
  });
  assert.equal(host.hasAttribute("data-ready"), true);
  assert.equal(timers.size, 0);
  modal.teardown();
});

test("pay modal shows Still loading Fazer at 3500ms and only surfaces recovery after 12000ms if fazer/ready never arrives", async (t) => {
  const elements: ElementFixture[] = [];
  const frames = new Map<number, () => void>();
  const timers = new Map<number, { callback: () => void; ms: number }>();
  const openedUrls: string[] = [];
  const sentMessages: unknown[] = [];
  let sequence = 0;
  const root = new ElementFixture();
  const win = Object.assign(new ElementFixture(), {
    open: (url: string) => {
      openedUrls.push(url);
      return null;
    },
  });
  const globals: Record<string, unknown> = {
    WEB_ORIGIN: "https://fazer.pro",
    window: win,
    document: { documentElement: root, createElement: () => { const element = new ElementFixture(); elements.push(element); return element; } },
    chrome: {
      runtime: {
        id: "fixture",
        getURL: (path: string) => `chrome-extension://fixture/${path}`,
        sendMessage: async (message: unknown) => {
          sentMessages.push(message);
          return { ok: true };
        },
      },
      storage: { local: { get: async () => ({}) }, onChanged: { addListener() { }, removeListener() { } } },
    },
    matchMedia: () => ({ matches: true }),
    requestAnimationFrame: (callback: () => void) => { frames.set(++sequence, callback); return sequence; },
    cancelAnimationFrame: (id: number) => frames.delete(id),
    setTimeout: (callback: () => void, ms = 0) => { timers.set(++sequence, { callback, ms }); return sequence; },
    clearTimeout: (id: number) => timers.delete(id),
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => { if (previous) Object.defineProperty(globalThis, key, previous); else Reflect.deleteProperty(globalThis, key); });
  }
  assert.equal(PAY_MODAL_SLOW_MS, 3_500);
  assert.equal(PAY_MODAL_READY_TIMEOUT_MS, 12_000);

  const modal = createPayModal();
  modal.open({ platform: "x", handle: "BuildWithBeast" });
  const host = elements[0];
  const statusEl = elements.find((el) => el.className === "splash-status")!;
  const recoveryEl = elements.find((el) => el.className === "splash-recovery")!;
  const retryBtn = elements.find((el) => el.textContent === "Retry")!;
  const openBtn = elements.find((el) => el.textContent === "Open on Fazer")!;

  const slowEntry = [...timers.entries()].find(([, entry]) => entry.ms === PAY_MODAL_SLOW_MS)!;
  timers.delete(slowEntry[0]);
  slowEntry[1].callback();
  assert.equal(statusEl.textContent, "Still loading Fazer...");
  assert.equal(host.hasAttribute("data-timed-out"), false);
  assert.equal(recoveryEl.hasAttribute("data-visible"), false);

  const timeoutEntry = [...timers.entries()].find(([, entry]) => entry.ms === PAY_MODAL_READY_TIMEOUT_MS)!;
  timers.delete(timeoutEntry[0]);
  timeoutEntry[1].callback();
  assert.equal(host.hasAttribute("data-timed-out"), true);
  assert.equal(recoveryEl.hasAttribute("data-visible"), true);
  assert.equal(statusEl.textContent, "Unable to reach Fazer right now.");

  retryBtn.listeners.get("click")?.({});
  assert.equal(host.hasAttribute("data-timed-out"), false);
  assert.equal(recoveryEl.hasAttribute("data-visible"), false);
  assert.equal(statusEl.textContent, "Verifying @BuildWithBeast...");
  assert.ok([...timers.values()].some((entry) => entry.ms === PAY_MODAL_READY_TIMEOUT_MS));

  openBtn.listeners.get("click")?.({});
  await new Promise((resolve) => setImmediate(resolve));
  // Open on Fazer routes through the worker's chrome.tabs path, never a bare window.open popup.
  assert.deepEqual(sentMessages, [{ type: "fazer/open-url", url: "/send/x/BuildWithBeast" }]);
  assert.deepEqual(openedUrls, []);
  assert.equal(modal.isOpen(), false);
  modal.teardown();
  assert.equal(timers.size, 0);
});

test("pay modal surfaces Retry and Open on Fazer immediately on iframe error and clears on ready", (t) => {
  const elements: ElementFixture[] = [];
  const frames = new Map<number, () => void>();
  const timers = new Map<number, { callback: () => void; ms: number }>();
  let sequence = 0;
  const root = new ElementFixture();
  const win = new ElementFixture();
  const globals: Record<string, unknown> = {
    WEB_ORIGIN: "https://fazer.pro",
    window: win,
    document: { documentElement: root, createElement: () => { const element = new ElementFixture(); elements.push(element); return element; } },
    chrome: { runtime: { id: "fixture", getURL: (path: string) => `chrome-extension://fixture/${path}` }, storage: { local: { get: async () => ({}) }, onChanged: { addListener() { }, removeListener() { } } } },
    matchMedia: () => ({ matches: true }),
    requestAnimationFrame: (callback: () => void) => { frames.set(++sequence, callback); return sequence; },
    cancelAnimationFrame: (id: number) => frames.delete(id),
    setTimeout: (callback: () => void, ms = 0) => { timers.set(++sequence, { callback, ms }); return sequence; },
    clearTimeout: (id: number) => timers.delete(id),
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => { if (previous) Object.defineProperty(globalThis, key, previous); else Reflect.deleteProperty(globalThis, key); });
  }
  const modal = createPayModal();
  modal.open({ platform: "x", handle: "BuildWithBeast" });
  const host = elements[0];
  const statusEl = elements.find((el) => el.className === "splash-status")!;
  const recoveryEl = elements.find((el) => el.className === "splash-recovery")!;
  const retryBtn = elements.find((el) => el.textContent === "Retry")!;
  const iframeEl = elements.find((el) => el.hasAttribute("allow")) as ElementFixture & { contentWindow?: unknown };
  iframeEl.contentWindow = {};

  iframeEl.listeners.get("error")?.({});
  assert.equal(host.hasAttribute("data-timed-out"), true);
  assert.equal(recoveryEl.hasAttribute("data-visible"), true);
  assert.equal(statusEl.textContent, "Unable to reach Fazer right now.");

  retryBtn.listeners.get("click")?.({});
  assert.equal(host.hasAttribute("data-timed-out"), false);
  assert.equal(recoveryEl.hasAttribute("data-visible"), false);

  win.listeners.get("message")?.({
    source: iframeEl.contentWindow,
    origin: "chrome-extension://fixture",
    data: { type: FAZER_READY },
  });
  assert.equal(host.hasAttribute("data-ready"), true);
  assert.equal(timers.size, 0);
  modal.teardown();
});

test("preconnectWebOrigin injects a single idempotent preconnect link and panelUrl keeps X focused params", () => {
  const headChildren: Array<Record<string, unknown>> = [];
  const doc = {
    head: {
      querySelector: (selector: string) =>
        headChildren.find((child) => selector.includes(String(child.origin ?? ""))) ?? null,
      appendChild: (node: Record<string, unknown>) => {
        headChildren.push(node);
        return node;
      },
    },
    createElement: () => {
      const attrs = new Map<string, string>();
      return {
        rel: "",
        href: "",
        crossOrigin: "",
        origin: "",
        setAttribute(k: string, v: string) {
          attrs.set(k, v);
          if (k === "data-fazer-origin") this.origin = v;
        },
        getAttribute(k: string) {
          return attrs.get(k) ?? null;
        },
      };
    },
  } as unknown as Document;

  preconnectWebOrigin("https://fazer.pro/panel", doc);
  preconnectWebOrigin("https://fazer.pro", doc);
  assert.equal(headChildren.length, 1);
  assert.equal(headChildren[0].rel, "preconnect");
  assert.equal(headChildren[0].href, "https://fazer.pro");
  assert.equal(headChildren[0].crossOrigin, "use-credentials");

  const url = new URL(panelUrl("https://fazer.pro", { view: "pay", platform: "x", handle: "BuildWithBeast" }, "light", { modal: true, palette: "cyan", signedInHint: true }));
  assert.equal(url.pathname, "/panel");
  assert.equal(url.searchParams.get("modal"), "1");
  assert.equal(url.searchParams.get("to"), "BuildWithBeast");
  assert.equal(url.searchParams.get("platform"), null);
});

test("splash renders pure 2D flat canonical Fazer Blue squircle badge with zero shadow or glow above Fazer wordmark", (t) => {
  const modalSource = readFileSync(new URL("./pay-modal.ts", import.meta.url), "utf8");
  assert.equal(FAZER_BRAND_BLUE.toLowerCase(), BRAND_PALETTES[FAZER_LOGO_PALETTE].base);
  assert.match(modalSource, /\.splash-badge\s*\{[\s\S]*width:\s*56px;\s*height:\s*56px;\s*border-radius:\s*16px;/);
  assert.match(modalSource, /\.splash-badge\s*\{[\s\S]*color:\s*#ffffff;\s*background:\s*#0000ff;/i);
  assert.match(modalSource, /\.splash-badge\s*\{[\s\S]*box-shadow:\s*none;\s*filter:\s*none;\s*border:\s*none;\s*outline:\s*none;/);
  assert.doesNotMatch(modalSource, /splash-badge-pulse/);
  assert.doesNotMatch(modalSource, /linear-gradient\([^)]*--fazer-accent/);
  assert.doesNotMatch(modalSource, /#3b82f6/i);

  const elements: ElementFixture[] = [];
  const root = new ElementFixture();
  const globals: Record<string, unknown> = {
    WEB_ORIGIN: "https://fazer.pro",
    window: new ElementFixture(),
    document: { documentElement: root, createElement: () => { const element = new ElementFixture(); elements.push(element); return element; } },
    chrome: { runtime: { id: "fixture", getURL: (path: string) => `chrome-extension://fixture/${path}` }, storage: { local: { get: async () => ({}) }, onChanged: { addListener() { }, removeListener() { } } } },
    matchMedia: () => ({ matches: true }),
    requestAnimationFrame: (callback: () => void) => { callback(); return 1; },
    cancelAnimationFrame: () => {},
    setTimeout: () => 1,
    clearTimeout: () => {},
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => { if (previous) Object.defineProperty(globalThis, key, previous); else Reflect.deleteProperty(globalThis, key); });
  }

  const modal = createPayModal();
  modal.open({ platform: "x", handle: "dex" });
  const host = elements[0];
  const hostStyle = host.attrs.get("style") ?? "";
  assert.match(hostStyle, /--modal-btn-bg:\s*#0000ff/);

  const splash = elements.find((element) => element.className === "splash")!;
  const badge = splash.children[0] as ElementFixture & { innerHTML?: string };
  assert.equal(badge.className, "splash-badge");
  assert.equal(badge.attrs.get("aria-hidden"), "true");
  assert.ok(String(badge.innerHTML ?? "").includes(FAZER_MARK_PATH));
  assert.equal(splash.children[1].className, "splash-wordmark");
  assert.equal(splash.children[1].textContent, "Fazer");
  modal.teardown();
});
