import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DEV_ORIGIN_OVERRIDE_KEY,
  PRODUCTION_WEB_ORIGIN,
  assertRuntimeWebOrigin,
  isLocalOrigin,
  purgeLocalOriginsFromStorage,
  resolveRuntimeOrigin,
} from "./origin.ts";

describe("production origin guard and localhost storage purge", () => {
  it("recognizes localhost and 127.0.0.1 variants as local origins", () => {
    assert.equal(isLocalOrigin("http://localhost:3000"), true);
    assert.equal(isLocalOrigin("https://127.0.0.1:3000"), true);
    assert.equal(isLocalOrigin("http://[::1]:3000"), true);
    assert.equal(isLocalOrigin("https://fazer.pro"), false);
  });

  it("enforces https://fazer.pro in production mode and throws on localhost or foreign origins", () => {
    assert.equal(assertRuntimeWebOrigin("https://fazer.pro", true), PRODUCTION_WEB_ORIGIN);
    assert.throws(() => assertRuntimeWebOrigin("http://localhost:3000", true));
    assert.throws(() => assertRuntimeWebOrigin("https://127.0.0.1:3000", true));
    assert.throws(() => assertRuntimeWebOrigin("https://evil.example", true));
    assert.equal(assertRuntimeWebOrigin("http://localhost:3000", false), "http://localhost:3000");
  });

  it("purges persisted localhost and 127.0.0.1 origins from storage on non-local startup", async () => {
    const store: Record<string, unknown> = {
      webOrigin: "http://127.0.0.1:3000",
      fazerWebOrigin: "http://localhost:3000",
      [DEV_ORIGIN_OVERRIDE_KEY]: "http://localhost:3000",
      sync: { signedIn: true, theme: "dark", palette: "blue" },
      customDebugOrigin: { url: "http://localhost:3001" },
    };
    const removed = await purgeLocalOriginsFromStorage(
      {
        async get() {
          return { ...store };
        },
        async remove(keys) {
          for (const k of Array.isArray(keys) ? keys : [keys]) delete store[k];
        },
      },
      PRODUCTION_WEB_ORIGIN,
    );
    assert.deepEqual(removed.sort(), ["customDebugOrigin", "fazerWebOrigin", "webOrigin"]);
    assert.ok("sync" in store);
    assert.equal(store[DEV_ORIGIN_OVERRIDE_KEY], "http://localhost:3000");
    assert.equal(resolveRuntimeOrigin(PRODUCTION_WEB_ORIGIN, store[DEV_ORIGIN_OVERRIDE_KEY], false), "http://localhost:3000");
    assert.equal(resolveRuntimeOrigin(PRODUCTION_WEB_ORIGIN, store[DEV_ORIGIN_OVERRIDE_KEY], true), PRODUCTION_WEB_ORIGIN);
    assert.equal(resolveRuntimeOrigin(PRODUCTION_WEB_ORIGIN, "not-a-url", false), PRODUCTION_WEB_ORIGIN);
    assert.equal("webOrigin" in store, false);
    assert.equal("fazerWebOrigin" in store, false);
  });

  it("wires build.mjs production lock and background startup purge", () => {
    const buildMjs = readFileSync(new URL("../build.mjs", import.meta.url), "utf8");
    const bg = readFileSync(new URL("./background.ts", import.meta.url), "utf8");
    assert.ok(buildMjs.includes('https://fazer.pro'));
    assert.ok(buildMjs.includes("IS_PRODUCTION"));
    assert.ok(bg.includes("assertRuntimeWebOrigin"));
    assert.ok(bg.includes("purgeLocalOriginsFromStorage"));
  });
});
