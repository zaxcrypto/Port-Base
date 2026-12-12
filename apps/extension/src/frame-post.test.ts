import assert from "node:assert/strict";
import { test } from "node:test";
import { frameStillOnOwnOrigin } from "./frame-post.ts";

const OWN = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";

test("a frame window still on the extension origin is detected (nothing may be posted yet)", () => {
  const win = { location: { origin: OWN } } as unknown as Window;
  assert.equal(frameStillOnOwnOrigin(win, OWN), true);
});

test("a committed cross-origin frame throws on location access and counts as ready", () => {
  const win = {
    get location(): Location {
      throw new DOMException("Blocked a frame with origin from accessing a cross-origin frame.", "SecurityError");
    },
  } as unknown as Window;
  assert.equal(frameStillOnOwnOrigin(win, OWN), false);
});

test("a same-origin window of another origin is not treated as our own", () => {
  const win = { location: { origin: "https://fazer.pro" } } as unknown as Window;
  assert.equal(frameStillOnOwnOrigin(win, OWN), false);
});
