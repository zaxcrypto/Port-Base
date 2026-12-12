import assert from "node:assert/strict";
import { test } from "node:test";
import { FRAME_LOAD_TIMEOUT_MS, FRAME_SLOW_MS, revealWhenReady } from "./frame-reveal.ts";

test("focused pay waits only for the authenticated ready message while other surfaces retain their fallback", (t) => {
  let listener: (event: { source: unknown; origin: string; data: unknown }) => void = () => {};
  const classes = new Set<string>();
  const timeouts: Array<() => void> = [];
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { addEventListener: (_: string, fn: typeof listener) => { listener = fn; } } });
  Object.defineProperty(globalThis, "document", { configurable: true, value: { body: { classList: { add: (name: string) => classes.add(name), remove: (name: string) => classes.delete(name) } } } });
  t.mock.method(globalThis, "setTimeout", (callback: () => void) => { timeouts.push(callback); return 1; });
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
    else Reflect.deleteProperty(globalThis, "window");
    if (previousDocument) Object.defineProperty(globalThis, "document", previousDocument);
    else Reflect.deleteProperty(globalThis, "document");
  });
  const frame = { contentWindow: {}, src: "" };
  const load = revealWhenReady(frame as HTMLIFrameElement, "https://fazer.pro", true);
  load("https://fazer.pro/panel?modal=1&platform=x&to=jack");
  assert.equal(timeouts.length, 0);
  assert.equal(classes.has("ready"), false);
  listener({ source: {}, origin: "https://fazer.pro", data: { type: "fazer/ready" } });
  listener({ source: frame.contentWindow, origin: "https://x.com", data: { type: "fazer/ready" } });
  listener({ source: frame.contentWindow, origin: "https://fazer.pro", data: { type: "fazer/ready", extra: true } });
  assert.equal(classes.has("ready"), false);
  listener({ source: frame.contentWindow, origin: "https://fazer.pro", data: { type: "fazer/ready" } });
  assert.equal(classes.has("ready"), true);
  load("https://fazer.pro/panel?modal=1&platform=x&to=alice");
  assert.equal(classes.has("ready"), false);
  revealWhenReady(frame as HTMLIFrameElement, "https://fazer.pro")("https://fazer.pro/panel?surface=popup");
  assert.equal(timeouts.length, 1);
  timeouts[0]();
  assert.equal(classes.has("ready"), true);
});

test("invokes onSlow at 3500ms, onError at 12000ms or iframe error, and cancels both timers cleanly on fazer/ready", (t) => {
  let messageListener: (event: { source: unknown; origin: string; data: unknown }) => void = () => {};
  let errorListener: () => void = () => {};
  const classes = new Set<string>();
  const timeouts = new Map<number, { fn: () => void; ms: number }>();
  let nextTimerId = 0;
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { addEventListener: (_: string, fn: typeof messageListener) => { messageListener = fn; } } });
  Object.defineProperty(globalThis, "document", { configurable: true, value: { body: { classList: { add: (name: string) => classes.add(name), remove: (name: string) => classes.delete(name), contains: (name: string) => classes.has(name) } } } });
  t.mock.method(globalThis, "setTimeout", (fn: () => void, ms: number) => {
    const id = ++nextTimerId;
    timeouts.set(id, { fn, ms });
    return id;
  });
  t.mock.method(globalThis, "clearTimeout", (id: number) => {
    timeouts.delete(id);
  });
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
    else Reflect.deleteProperty(globalThis, "window");
    if (previousDocument) Object.defineProperty(globalThis, "document", previousDocument);
    else Reflect.deleteProperty(globalThis, "document");
  });

  let errorCount = 0;
  let readyCount = 0;
  let slowCount = 0;
  const frame = {
    contentWindow: {},
    src: "",
    addEventListener: (event: string, fn: () => void) => {
      if (event === "error") errorListener = fn;
    },
  };
  const load = revealWhenReady(
    frame as unknown as HTMLIFrameElement,
    "https://fazer.pro",
    false,
    () => { readyCount += 1; },
    () => { errorCount += 1; },
    () => { slowCount += 1; },
  );

  assert.equal(FRAME_SLOW_MS, 3_500);
  assert.equal(FRAME_LOAD_TIMEOUT_MS, 12_000);

  load("https://fazer.pro/panel?surface=float");
  assert.equal(timeouts.size, 2);
  errorListener();
  assert.equal(errorCount, 1);
  assert.equal(timeouts.size, 0);
  assert.equal(classes.has("ready"), false);

  load("https://fazer.pro/panel?surface=float");
  const slowEntry = [...timeouts.entries()].find(([, entry]) => entry.ms === FRAME_SLOW_MS)!;
  timeouts.delete(slowEntry[0]);
  slowEntry[1].fn();
  assert.equal(slowCount, 1);
  assert.equal(errorCount, 1);

  const errorEntry = [...timeouts.entries()].find(([, entry]) => entry.ms === FRAME_LOAD_TIMEOUT_MS)!;
  timeouts.delete(errorEntry[0]);
  errorEntry[1].fn();
  assert.equal(errorCount, 2);

  load("https://fazer.pro/panel?surface=float");
  assert.equal(timeouts.size, 2);
  messageListener({ source: frame.contentWindow, origin: "https://fazer.pro", data: { type: "fazer/ready" } });
  assert.equal(classes.has("ready"), true);
  assert.equal(readyCount, 1);
  assert.equal(timeouts.size, 0);
});
