import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseCallOwnerResponse } from "./settings-bridge.ts";

const VALID_UUID = "11111111-1111-4111-8111-111111111111";

describe("call owner bridge response classification (#105)", () => {
  it("treats only authoritative { ok: true, callId: null } as absent and valid UUID as owned", () => {
    assert.deepEqual(parseCallOwnerResponse({ ok: true, callId: VALID_UUID }), {
      status: "owned",
      callId: VALID_UUID,
    });
    assert.deepEqual(parseCallOwnerResponse({ ok: true, callId: null }), {
      status: "absent",
      callId: null,
    });
  });

  it("keeps transport failure, missing ok, error, and invalid payloads as unknown", () => {
    const unknown = { status: "unknown", callId: null };
    assert.deepEqual(parseCallOwnerResponse(null), unknown);
    assert.deepEqual(parseCallOwnerResponse(undefined), unknown);
    assert.deepEqual(parseCallOwnerResponse({ ok: false, error: "storage_error" }), unknown);
    assert.deepEqual(parseCallOwnerResponse({ ok: false, callId: null }), unknown);
    assert.deepEqual(parseCallOwnerResponse({ callId: null }), unknown);
    assert.deepEqual(parseCallOwnerResponse({ ok: true }), unknown);
    assert.deepEqual(parseCallOwnerResponse({ ok: true, callId: "not-a-uuid" }), unknown);
    assert.deepEqual(parseCallOwnerResponse("bad"), unknown);
  });

  it("background worker reports storage failure explicitly instead of { callId: null }", () => {
    const bg = readFileSync(new URL("./background.ts", import.meta.url), "utf8");
    assert.ok(bg.includes('sendResponse?.({ ok: false, error: "storage_error" })'));
    assert.ok(bg.includes("sendResponse?.({ ok: true, callId: null })"));
    assert.ok(bg.includes('sendResponse?.({ ok: false, error: "invalid_owner" })'));
  });
});
