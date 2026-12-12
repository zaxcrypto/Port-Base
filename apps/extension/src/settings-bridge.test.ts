import assert from "node:assert/strict";
import { test } from "node:test";
import { connectSettings } from "./settings-bridge.ts";
import { SYNC_KEY } from "./messages.ts";

/**
 * The settings bridge mirrors what framed pages report into SYNC_KEY. A framed page never owns the
 * network mode - it mirrors the worker's - so the mirror write must not rewrite the mode, or every
 * report would clobber a testnet pick back to the mainnet default.
 */

const WEB_ORIGIN = "https://fazer.pro";

function harness(initial: Record<string, unknown>) {
  const store: Record<string, unknown> = { ...initial };
  const windowListeners: Array<(event: unknown) => void> = [];
  const frameWindow = {};
  const frame = { contentWindow: frameWindow } as unknown as HTMLIFrameElement;

  (globalThis as Record<string, unknown>).chrome = {
    runtime: {
      id: "test",
      getURL: (path: string) => `chrome-extension://test/${path}`,
      sendMessage: () => Promise.resolve(null),
      onMessage: { addListener: () => {} },
    },
    storage: {
      local: {
        get: (keys: string | string[]) => {
          const list = Array.isArray(keys) ? keys : [keys];
          const out: Record<string, unknown> = {};
          for (const key of list) if (key in store) out[key] = store[key];
          return Promise.resolve(out);
        },
        set: (values: Record<string, unknown>) => {
          Object.assign(store, values);
          return Promise.resolve();
        },
      },
      onChanged: { addListener: () => {} },
    },
  };
  (globalThis as Record<string, unknown>).window = {
    addEventListener: (_type: string, listener: (event: unknown) => void) => windowListeners.push(listener),
  };
  (globalThis as Record<string, unknown>).document = {
    documentElement: { dataset: {}, style: { setProperty: () => {} } },
  };

  return {
    store,
    frame,
    emit: (data: unknown) => {
      for (const listener of windowListeners) listener({ source: frameWindow, origin: WEB_ORIGIN, data });
    },
  };
}

test("a framed page's sync report never rewrites the mirrored network mode", async () => {
  const h = harness({
    [SYNC_KEY]: { signedIn: false, networkMode: "testnet", theme: "dark", palette: "cyan", updatedAt: 1 },
  });
  connectSettings(h.frame, WEB_ORIGIN);
  h.emit({ type: "fazer/sync", signedIn: true, theme: "dark", palette: "cyan", networkMode: "testnet" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const written = h.store[SYNC_KEY] as Record<string, unknown>;
  assert.equal(written.signedIn, true);
  assert.equal(written.networkMode, "testnet", "the mirror write must keep the stored mode");
});

test("a framed page's sync report preserves mainnet too", async () => {
  const h = harness({
    [SYNC_KEY]: { signedIn: true, networkMode: "mainnet", theme: "light", palette: "base-blue", updatedAt: 1 },
  });
  connectSettings(h.frame, WEB_ORIGIN);
  h.emit({ type: "fazer/sync", signedIn: true, theme: "dark", palette: "base-blue", networkMode: "mainnet" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const written = h.store[SYNC_KEY] as Record<string, unknown>;
  assert.equal(written.theme, "dark");
  assert.equal(written.networkMode, "mainnet");
});
