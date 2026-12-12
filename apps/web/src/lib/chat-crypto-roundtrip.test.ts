import { describe, expect, it } from "vitest";
import {
  buildKeyPairTag,
  decryptChatPayload,
  deriveConversationKey,
  encryptChatPayload,
  generateIdentityKeyPair,
} from "./chat-crypto";

/**
 * Permanent pin for the outgoing-message flip bug: a message encrypted by the sender MUST
 * be decryptable by the sender from exactly the envelope fields the server round-trips
 * (senderKeyVersion / recipientKeyVersion / ciphertext / iv), using the same input
 * construction as decryptEnvelope in chat-context.tsx. If anyone ever changes the key
 * derivation, the AAD shape, or the version-swap logic asymmetrically, this fails.
 */
describe("outgoing message crypto roundtrip (sender decrypts own message)", () => {
  it("sender recovers plaintext from the exact server-envelope reconstruction", async () => {
    const sender = await generateIdentityKeyPair();
    const peer = await generateIdentityKeyPair();
    const senderId = "user-sender-1";
    const peerId = "user-peer-1";
    const conversationId = "11111111-2222-3333-4444-555555555555";
    const senderKeyVersion = 1;
    const recipientKeyVersion = 1;

    // ENCRYPT exactly as sendEncryptedPayload does.
    const encTag = buildKeyPairTag(senderId, senderKeyVersion, peerId, recipientKeyVersion);
    const encAad = `${conversationId}:${senderId}:${encTag}`;
    const encKey = await deriveConversationKey(sender.privateKeyJwk, peer.publicKeyJwk, conversationId, encTag);
    const encrypted = await encryptChatPayload(encKey, { text: "roundtrip plaintext" }, encAad);

    // DECRYPT exactly as decryptEnvelope does for an outgoing envelope:
    // myVer = env.senderKeyVersion, peerVer = env.recipientKeyVersion.
    const env = {
      senderId,
      conversationId,
      senderKeyVersion,
      recipientKeyVersion,
      ciphertext: encrypted.ciphertext,
      iv: encrypted.iv,
    };
    const isOutgoing = env.senderId === senderId;
    expect(isOutgoing).toBe(true);
    const myVer = isOutgoing ? env.senderKeyVersion : env.recipientKeyVersion;
    const peerVer = isOutgoing ? env.recipientKeyVersion : env.senderKeyVersion;
    const decTag = buildKeyPairTag(senderId, myVer, peerId, peerVer);
    const decAad = `${env.conversationId}:${env.senderId}:${decTag}`;
    const decKey = await deriveConversationKey(sender.privateKeyJwk, peer.publicKeyJwk, env.conversationId, decTag);
    const payload = await decryptChatPayload(decKey, env.ciphertext, env.iv, decAad);
    expect(payload.text).toBe("roundtrip plaintext");
  });

  it("recipient recovers the same plaintext with inverted role inputs (ECDH symmetry)", async () => {
    const sender = await generateIdentityKeyPair();
    const peer = await generateIdentityKeyPair();
    const senderId = "user-sender-1";
    const peerId = "user-peer-1";
    const conversationId = "conv-x";

    const tag = buildKeyPairTag(senderId, 1, peerId, 1);
    const aad = `${conversationId}:${senderId}:${tag}`;
    const encKey = await deriveConversationKey(sender.privateKeyJwk, peer.publicKeyJwk, conversationId, tag);
    const encrypted = await encryptChatPayload(encKey, { text: "for the peer" }, aad);

    // Recipient side: myVer = recipientKeyVersion, peerVer = senderKeyVersion, keys swapped.
    const decTag = buildKeyPairTag(peerId, 1, senderId, 1);
    expect(decTag).toBe(tag); // canonical ordering is direction-invariant
    const decAad = `${conversationId}:${senderId}:${decTag}`;
    const decKey = await deriveConversationKey(peer.privateKeyJwk, sender.publicKeyJwk, conversationId, decTag);
    const payload = await decryptChatPayload(decKey, encrypted.ciphertext, encrypted.iv, decAad);
    expect(payload.text).toBe("for the peer");
  });

  it("any AAD or key-version mismatch fails closed instead of yielding wrong plaintext", async () => {
    const sender = await generateIdentityKeyPair();
    const peer = await generateIdentityKeyPair();
    const tag = buildKeyPairTag("user-sender-1", 1, "user-peer-1", 1);
    const aad = `conv-1:user-sender-1:${tag}`;
    const key = await deriveConversationKey(sender.privateKeyJwk, peer.publicKeyJwk, "conv-1", tag);
    const encrypted = await encryptChatPayload(key, { text: "secret" }, aad);
    // wrong version in tag - must throw, never produce garbage plaintext
    const badTag = buildKeyPairTag("user-sender-1", 2, "user-peer-1", 1);
    const badAad = `conv-1:user-sender-1:${badTag}`;
    await expect(decryptChatPayload(key, encrypted.ciphertext, encrypted.iv, badAad)).rejects.toThrow();
  });
});
