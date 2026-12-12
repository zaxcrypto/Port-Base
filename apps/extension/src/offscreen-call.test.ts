import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  asExtensionCallKeyRecord,
  buildKeyPairTag,
  callSignalAad,
  decryptCallSignal,
  deriveConversationKey,
  encryptCallSignal,
  keyMatchesCalleeCall,
} from "./offscreen-call-crypto.ts";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

async function exportKeyPair() {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const [publicKeyJwk, privateKeyJwk] = await Promise.all([
    crypto.subtle.exportKey("jwk", pair.publicKey),
    crypto.subtle.exportKey("jwk", pair.privateKey),
  ]);
  return { publicKeyJwk, privateKeyJwk };
}

describe("extension offscreen call signaling protocol", () => {
  it("derives the same AES-GCM conversation key on caller and callee sides", async () => {
    const caller = await exportKeyPair();
    const callee = await exportKeyPair();
    const tag = buildKeyPairTag("caller", 3, "callee", 7);
    assert.equal(tag, buildKeyPairTag("callee", 7, "caller", 3));
    const callerKey = await deriveConversationKey(caller.privateKeyJwk, callee.publicKeyJwk, "conv1", tag);
    const calleeKey = await deriveConversationKey(callee.privateKeyJwk, caller.publicKeyJwk, "conv1", tag);
    const payload = { type: "offer" as const, sdp: "v=0 encrypted-sdp" };
    const aad = callSignalAad("call1", payload.type, "caller");
    const encrypted = await encryptCallSignal(callerKey, payload, aad);
    const decrypted = await decryptCallSignal(calleeKey, encrypted.ciphertext, encrypted.iv, aad);
    assert.deepEqual(decrypted, payload);
    await assert.rejects(decryptCallSignal(calleeKey, encrypted.ciphertext, encrypted.iv, callSignalAad("call1", "answer", "caller")));
  });

  it("validates mirrored identity keys and matches only the exact callee key version", () => {
    const valid = asExtensionCallKeyRecord({
      userId: "callee",
      keyVersion: 7,
      privateKeyJwk: { kty: "EC", crv: "P-256", x: "x", y: "y", d: "secret" },
      publicKeyJwk: { kty: "EC", crv: "P-256", x: "x", y: "y" },
      fingerprint: "a".repeat(64),
      syncedAt: 1,
    });
    assert.ok(valid);
    assert.equal(keyMatchesCalleeCall(valid, { calleeId: "callee", calleeKeyVersion: 7 }), true);
    assert.equal(keyMatchesCalleeCall(valid, { calleeId: "callee", calleeKeyVersion: 8 }), false);
    assert.equal(keyMatchesCalleeCall(valid, { calleeId: "other", calleeKeyVersion: 7 }), false);
    assert.equal(asExtensionCallKeyRecord({ ...valid, privateKeyJwk: { kty: "EC", crv: "P-256", x: "x", y: "y" } }), null);
  });

  it("background creates, owns, controls, and closes exactly one offscreen document", () => {
    const bg = read("./background.ts");
    assert.ok(bg.includes('url: "offscreen.html"'));
    assert.ok(bg.includes('reasons: ["USER_MEDIA", "WEB_RTC", "AUDIO_PLAYBACK"]'));
    assert.ok(bg.includes("setOffscreenCallOwner(callId)"));
    assert.ok(bg.includes("clearOffscreenCallOwner(callId)"));
    assert.ok(bg.includes("OFFSCREEN_CONTROL_CALL_MESSAGE"));
    assert.ok(bg.includes("rehydrateOffscreenOwner"), "worker restart must validate stale offscreen ownership");
    assert.ok(bg.includes('lastOffscreenStartFailure === "stale"'), "a dead ring must be ledgered instead of restored as a ghost");
    assert.ok(bg.includes("chrome.offscreen.closeDocument"));
    assert.equal(bg.includes('url: "/call/mic-permission"'), false);
  });

  it("offscreen uses exact callee accept ordering and terminal media cleanup", () => {
    const offscreen = read("./offscreen.ts");
    assert.ok(offscreen.includes("executeCalleeAccept"));
    assert.ok(offscreen.includes("acquireMic"));
    assert.ok(offscreen.includes("deriveKey"));
    assert.ok(offscreen.includes("postAccept"));
    assert.ok(offscreen.includes("engine.dispose"));
    assert.ok(offscreen.includes("track.stop()"));
    assert.ok(offscreen.includes("OFFSCREEN_CALL_STATE_MESSAGE"));
    assert.equal(/chrome\.storage\.[a-z]/i.test(offscreen), false, "offscreen documents only expose chrome.runtime");
    assert.ok(offscreen.includes("OFFSCREEN_GET_KEY_MESSAGE"), "the worker brokers the mirrored key to the offscreen document");
    assert.ok(offscreen.includes("accept_error"), "malformed mirrored key material cannot strand the call owner");
    assert.ok(offscreen.includes("latestOfferIndex"), "batched signaling applies only the newest SDP offer like the web provider");
    assert.ok(offscreen.includes("signalRetryTimer"), "the callee retries renegotiation before the handshake watchdog");
    assert.ok(
      offscreen.indexOf('current.phase = "active"') < offscreen.indexOf("postJson(`/api/chat/calls/${current.callId}/connected`)"),
      "WebRTC connectivity must activate the island before the connected timestamp write",
    );
    assert.ok(offscreen.includes("await Promise.race"), "terminal cleanup waits briefly for the server end request before document closure");
    const bg = read("./background.ts");
    assert.ok(bg.includes('sender.url !== chrome.runtime.getURL("offscreen.html")'));
  });

  it("mic permission page covers granted prompt and denied branches at the extension origin", () => {
    const page = read("./mic-permission.ts");
    assert.ok(page.includes('state === "granted"'));
    assert.ok(page.includes('state === "denied"'));
    assert.ok(page.includes("grantAndContinue"));
    assert.ok(page.includes("status.onchange"));
    assert.ok(page.includes("grantedPublished"), "permission query/onchange races cannot resume the same call twice");
    assert.ok(page.includes('currentState === "denied"'), "a dismissed prompt must not be misclassified as a durable denial");
    assert.ok(page.includes('render("prompt")'), "a dismissed prompt leaves the compact popup available for a real user retry");
    const html = read("./mic-permission.html");
    assert.ok(html.includes("fazer-icon-3d.svg"));
    assert.equal([0x2013, 0x2014].some((code) => html.includes(String.fromCharCode(code))), false);
  });

  it("web call provider refuses to create a second callee peer connection", () => {
    const web = readFileSync(new URL("../../../apps/web/src/features/chat/calls/call-context.tsx", import.meta.url), "utf8");
    assert.ok(web.includes("extensionOwnedCallId() === live.id"));
    const sync = read("./fazer-sync.ts");
    assert.ok(sync.includes("EXTENSION_CALL_OWNER_MESSAGE"));
    assert.ok(sync.includes("publishExtensionCallOwner"));
  });
});
