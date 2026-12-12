import { describe, expect, it } from "vitest";
import {
  buildKeyPairTag,
  callSignalAad,
  computeSafetyNumber,
  decryptCallSignal,
  decryptChatPayload,
  deriveConversationKey,
  deriveSelfOutboxKey,
  encryptCallSignal,
  encryptChatPayload,
  generateIdentityKeyPair,
  unwrapPrivateKeyWithPin,
  wrapPrivateKeyWithPin,
} from "./chat-crypto";

describe("chat-crypto E2EE engine", () => {
  it("performs full Alice <-> Bob ECDH + AES-256-GCM round-trip and rejects tampered ciphertext or AAD", async () => {
    const alice = await generateIdentityKeyPair();
    const bob = await generateIdentityKeyPair();
    const convId = "11111111-1111-4111-8111-111111111111";
    const tag = buildKeyPairTag("user-alice", 1, "user-bob", 1);

    const aliceKey = await deriveConversationKey(alice.privateKeyJwk, bob.publicKeyJwk, convId, tag);
    const bobKey = await deriveConversationKey(bob.privateKeyJwk, alice.publicKeyJwk, convId, tag);

    const aad = `${convId}:user-alice:${tag}`;
    const payload = {
      text: "gm bob! sending 100 USDC on Arc",
      replyTo: { id: "msg-0", senderName: "Bob", text: "ready?" },
    };

    const encrypted = await encryptChatPayload(aliceKey, payload, aad);
    expect(encrypted.ciphertext).not.toContain("100 USDC");

    const decrypted = await decryptChatPayload(bobKey, encrypted.ciphertext, encrypted.iv, aad);
    expect(decrypted).toEqual(payload);

    const returnPayload = { text: "gm alice, claim received" };
    const returnAad = convId + ":user-bob:" + tag;
    const returnEncrypted = await encryptChatPayload(bobKey, returnPayload, returnAad);
    const returnDecrypted = await decryptChatPayload(
      aliceKey,
      returnEncrypted.ciphertext,
      returnEncrypted.iv,
      returnAad,
    );
    expect(returnDecrypted).toEqual(returnPayload);

    // Wrong AAD (e.g. cross-conversation replay attempt) must fail authentication
    await expect(
      decryptChatPayload(bobKey, encrypted.ciphertext, encrypted.iv, `${convId}:user-mallory:${tag}`),
    ).rejects.toThrow();

    // Tampered ciphertext must fail authentication
    const tampered =
      encrypted.ciphertext.slice(0, -2) + (encrypted.ciphertext.endsWith("AA") ? "BB" : "AA");
    await expect(decryptChatPayload(bobKey, tampered, encrypted.iv, aad)).rejects.toThrow();
  });

  it("wraps and unwraps private keys with PIN backup and rejects wrong PIN", async () => {
    const identity = await generateIdentityKeyPair();
    // Use faster iterations in unit test while verifying exact PBKDF2 + AES-GCM path
    const backup = await wrapPrivateKeyWithPin(identity.privateKeyJwk, "482910", 10_000);
    expect(backup.iterations).toBe(10_000);
    expect(backup.encryptedPrivateKey).not.toContain(identity.privateKeyJwk.d ?? "");

    const restored = await unwrapPrivateKeyWithPin(backup, "482910");
    expect(restored.d).toBe(identity.privateKeyJwk.d);
    expect(restored.x).toBe(identity.privateKeyJwk.x);

    await expect(unwrapPrivateKeyWithPin(backup, "000000")).rejects.toThrow("INVALID_PIN");
  });

  it("computes symmetric 60-digit safety numbers regardless of argument order", async () => {
    const alice = await generateIdentityKeyPair();
    const bob = await generateIdentityKeyPair();

    const snAB = await computeSafetyNumber(alice.fingerprint, bob.fingerprint);
    const snBA = await computeSafetyNumber(bob.fingerprint, alice.fingerprint);
    expect(snAB).toBe(snBA);
    expect(snAB).toMatch(/^(\d{5} ){11}\d{5}$/);
  });

  it("keeps historical key versions readable after one peer rotates keys", async () => {
    const aliceV1 = await generateIdentityKeyPair();
    const aliceV2 = await generateIdentityKeyPair();
    const bobV1 = await generateIdentityKeyPair();
    const convId = "22222222-2222-4222-8222-222222222222";

    const tagV1 = buildKeyPairTag("alice", 1, "bob", 1);
    const tagV2 = buildKeyPairTag("alice", 2, "bob", 1);

    const kAliceV1 = await deriveConversationKey(aliceV1.privateKeyJwk, bobV1.publicKeyJwk, convId, tagV1);
    const kBobV1 = await deriveConversationKey(bobV1.privateKeyJwk, aliceV1.publicKeyJwk, convId, tagV1);
    const kAliceV2 = await deriveConversationKey(aliceV2.privateKeyJwk, bobV1.publicKeyJwk, convId, tagV2);
    const kBobV2 = await deriveConversationKey(bobV1.privateKeyJwk, aliceV2.publicKeyJwk, convId, tagV2);

    const oldMsg = await encryptChatPayload(kAliceV1, { text: "before reset" }, `${convId}:alice:${tagV1}`);
    const newMsg = await encryptChatPayload(kAliceV2, { text: "after reset" }, `${convId}:alice:${tagV2}`);

    // Bob can still read oldMsg using Alice's v1 public key AND newMsg using Alice's v2 public key
    expect(await decryptChatPayload(kBobV1, oldMsg.ciphertext, oldMsg.iv, `${convId}:alice:${tagV1}`)).toEqual({
      text: "before reset",
    });
    expect(await decryptChatPayload(kBobV2, newMsg.ciphertext, newMsg.iv, `${convId}:alice:${tagV2}`)).toEqual({
      text: "after reset",
    });
  });

  it("encrypts and decrypts self pending outbox payloads cleanly and isolates users", async () => {
    const alice = await generateIdentityKeyPair();
    const bob = await generateIdentityKeyPair();
    const convId = "33333333-3333-4333-8333-333333333333";
    const clientId = "44444444-4444-4444-8444-444444444444";
    const aad = `outbox:${convId}:${clientId}`;

    const aliceSelfKey = await deriveSelfOutboxKey(alice.privateKeyJwk, alice.publicKeyJwk, "user-alice");
    const bobSelfKey = await deriveSelfOutboxKey(bob.privateKeyJwk, bob.publicKeyJwk, "user-bob");

    const payload = { text: "waiting for peer to open Fazer" };
    const encrypted = await encryptChatPayload(aliceSelfKey, payload, aad);
    expect(encrypted.ciphertext).not.toContain("waiting for peer");

    const decrypted = await decryptChatPayload(aliceSelfKey, encrypted.ciphertext, encrypted.iv, aad);
    expect(decrypted).toEqual(payload);

    await expect(decryptChatPayload(bobSelfKey, encrypted.ciphertext, encrypted.iv, aad)).rejects.toThrow();
    await expect(decryptChatPayload(aliceSelfKey, encrypted.ciphertext, encrypted.iv, `outbox:${convId}:other`)).rejects.toThrow();
  });
});

describe("call signal envelopes", () => {
  it("encrypts and decrypts WebRTC signals over the conversation key", async () => {
    const alice = await generateIdentityKeyPair();
    const bob = await generateIdentityKeyPair();
    const callId = "55555555-5555-4555-8555-555555555555";
    const convId = "66666666-6666-4666-8666-666666666666";
    // Callers and callee pass key versions in opposite order; the sorted tag derives one shared key.
    const tag = buildKeyPairTag("user-alice", 2, "user-bob", 3);
    const aliceKey = await deriveConversationKey(alice.privateKeyJwk, bob.publicKeyJwk, convId, tag);
    const bobKey = await deriveConversationKey(bob.privateKeyJwk, alice.publicKeyJwk, convId, tag);

    const offer = { type: "offer" as const, sdp: "v=0 o=- 1 IN IP4 0.0.0.0 s=-" };
    const { ciphertext, iv } = await encryptCallSignal(aliceKey, offer, callSignalAad(callId, "offer", "user-alice"));
    expect(ciphertext).not.toContain("v=0");

    const decrypted = await decryptCallSignal(bobKey, ciphertext, iv, callSignalAad(callId, "offer", "user-alice"));
    expect(decrypted).toEqual(offer);

    // A signal replayed with a different kind, sender or call id fails authentication.
    await expect(
      decryptCallSignal(bobKey, ciphertext, iv, callSignalAad(callId, "answer", "user-alice")),
    ).rejects.toThrow();
    await expect(
      decryptCallSignal(bobKey, ciphertext, iv, callSignalAad(callId, "offer", "user-mallory")),
    ).rejects.toThrow();
    await expect(
      decryptCallSignal(bobKey, ciphertext, iv, callSignalAad("77777777-7777-4777-8777-777777777777", "offer", "user-alice")),
    ).rejects.toThrow();
  });
});
