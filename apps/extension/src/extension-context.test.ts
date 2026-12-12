import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  addRuntimeMessageListener,
  addStorageChangedListener,
  extensionContextValid,
  extensionRuntimeId,
  extensionUrl,
  readLocalStorage,
  removeRuntimeMessageListener,
  removeStorageChangedListener,
  sendRuntimeMessage,
  writeLocalStorage,
  writeSessionStorage,
} from "./extension-context.ts";

function stripComments(source: string): string {
  let output = "";
  let quote: string | null = null;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    const next = source[index + 1];
    if (quote) {
      output += char;
      if (char === "\\") {
        output += next ?? "";
        index += 1;
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char;
      output += char;
      continue;
    }
    if (char === "/" && next === "/") {
      while (index < source.length && source[index] !== "\n") index += 1;
      output += "\n";
      continue;
    }
    if (char === "/" && next === "*") {
      index += 2;
      while (index < source.length && !(source[index] === "*" && source[index + 1] === "/")) index += 1;
      index += 1;
      continue;
    }
    output += char;
  }
  return output;
}

describe("invalidated extension context guards", () => {
  it("fails closed when no extension context exists", async () => {
    assert.equal(extensionRuntimeId(), null);
    assert.equal(extensionContextValid(), false);
    assert.equal(extensionUrl("float.html"), null);
    assert.equal(await sendRuntimeMessage({ type: "test" }), null);
    assert.deepEqual(await readLocalStorage("key"), {});
    await writeLocalStorage({ key: true });
    await writeSessionStorage({ key: true });
    assert.equal(addRuntimeMessageListener(() => {}), false);
    assert.equal(addStorageChangedListener(() => {}), false);
    removeRuntimeMessageListener(() => {});
    removeStorageChangedListener(() => {});
  });

  it("swallows synchronous invalidated-context throws instead of surfacing extension errors", async () => {
    const globalObject = globalThis as Record<string, unknown>;
    const prior = globalObject.chrome;
    const invalidated = () => {
      throw new Error("Extension context invalidated.");
    };
    globalObject.chrome = {
      runtime: {
        id: "test-extension",
        getURL: invalidated,
        sendMessage: invalidated,
        onMessage: { addListener: invalidated, removeListener: invalidated },
      },
      storage: {
        local: { get: invalidated, set: invalidated },
        session: { set: invalidated },
        onChanged: { addListener: invalidated, removeListener: invalidated },
      },
    };
    try {
      assert.equal(extensionContextValid(), true);
      assert.equal(extensionUrl("float.html"), null);
      assert.equal(await sendRuntimeMessage({ type: "test" }), null);
      assert.deepEqual(await readLocalStorage("key"), {});
      await writeLocalStorage({ key: true });
      await writeSessionStorage({ key: true });
      assert.equal(addRuntimeMessageListener(() => {}), false);
      assert.equal(addStorageChangedListener(() => {}), false);
      removeRuntimeMessageListener(() => {});
      removeStorageChangedListener(() => {});
    } finally {
      if (prior === undefined) delete globalObject.chrome;
      else globalObject.chrome = prior;
    }
  });
  it("keeps content-script surfaces behind the guarded extension context wrappers", () => {
    const files = ["content.ts", "fazer-sync.ts", "pay-button.ts", "pay-modal.ts", "settings-bridge.ts", "float.ts"];
    for (const file of files) {
      const source = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
      const executable = stripComments(source)
        .replaceAll("chrome.runtime.MessageSender", "")
        .replaceAll("chrome.storage.StorageChange", "");
      assert.equal(/chrome\.(?:runtime|storage)\s*\./.test(executable), false, `${file} uses chrome extension APIs directly`);
    }
  });
});
