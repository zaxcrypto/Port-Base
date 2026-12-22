import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const src = readFileSync(resolve(__dirname, "chat-context.tsx"), "utf8");
const setup = src.slice(src.indexOf("const setupE2eePin"), src.indexOf("const unlockE2eePin"));
const unlock = src.slice(src.indexOf("const unlockE2eePin"), src.indexOf("const changeE2eePin"));
const cryptoKey = src.slice(src.indexOf("const getConversationCryptoKey"), src.indexOf("const subscribeChatEvents"));
const revalidate = src.slice(src.indexOf("const revalidateUnlockedMessages"), src.indexOf("/** Infinite scroll up"));
const bootstrap = src.slice(src.indexOf("const ensureE2eeBootstrap"), src.indexOf("// Fire the bootstrap when a chat surface"));

describe("E2EE non-resetting key hydration", () => {
  it("uses the unlock signal only to recheck the current account's local key", () => {
    const sync = src.slice(src.indexOf("// Another tab can finish PIN"), src.indexOf("// Session can land"));
    expect(sync.match(/channel\.postMessage\(.*\)/g)).toEqual(['channel.postMessage("ready")']);
    expect(sync).toContain("loadLocalChatKeyByVersion(currentUserId, version)");
    expect(sync).toContain("currentUserIdRef.current !== currentUserId");
    expect(sync).toContain("local.privateKeyJwk?.x !== expected.x");
    expect(sync).toContain("local.privateKeyJwk?.y !== expected.y");
    expect(sync).not.toContain("setInterval");
  });

  it("fails closed when the own-keys verification fetch fails", () => {
    expect(setup).toContain('if (!keysRes?.ok) return { kind: "fetch_failed" as const };');
    expect(setup).toContain('"Could not verify encryption keys. Try again."');
    expect(setup.indexOf('fetch("/api/chat/keys"')).toBeLessThan(setup.indexOf("generateIdentityKeyPair()"));
  });

  it("hydrates an existing server backup as needs_unlock instead of rotating it", () => {
    expect(setup).toContain("if (serverActiveVersion && keyData.backup)");
    expect(setup).toContain("setServerBackup(write.backup)");
    expect(setup).toContain("setServerPublicKeys(write.publicKeys)");
    expect(setup).toContain('setE2eeStatus("needs_unlock")');
    expect(setup).toContain('"Encryption keys already exist. Enter your Chat PIN to unlock."');
  });

  it("checks the exact active local key version before any reset endpoint can be chosen", () => {
    const versionedLookup = setup.indexOf("loadLocalChatKeyByVersion(uid, serverActiveVersion)");
    const resetEndpoint = setup.indexOf('"/api/chat/keys/reset"');
    expect(versionedLookup).toBeGreaterThan(-1);
    expect(resetEndpoint).toBeGreaterThan(versionedLookup);
    expect(setup).toContain('kind: "reused" as const');
    expect(setup).toContain('body: JSON.stringify(\n                serverActiveVersion\n                  ? { backup }');
  });

  it("bootstraps the exact active versioned key when latest points at another version", () => {
    expect(bootstrap).toContain("loadLocalChatKeyByVersion(keyData.userId, keyData.activeKeyVersion)");
    expect(bootstrap).toContain("await saveLocalChatKey(local).catch(() => {})");
  });
});

describe("symmetric peer-version decryption recovery", () => {
  it("never substitutes a mismatched fallback peer key version", () => {
    expect(cryptoKey).not.toContain("fallbackVersion");
    expect(cryptoKey).toContain("peerPublicKeys?.[peerVersion]");
    expect(cryptoKey).toContain("fresh?.publicKeys?.[peerVersion]");
  });

  it("dedupes exact peer key history fetches per peer", () => {
    expect(src).toContain("peerKeysInflightRef");
    expect(src).toContain('fetch(`/api/chat/keys?userId=${encodeURIComponent(peerId)}`');
    expect(src).toContain("peerKeysInflightRef.current.delete(peerId)");
  });

  it("re-decrypts the active thread immediately after setup or unlock", () => {
    expect(revalidate).toContain("messagesLoaded: false");
    expect(revalidate).toContain("decryptError");
    expect(revalidate).toContain("await refreshConversations()");
    expect(revalidate).toContain("messagesInflightRef.current.get(activeId)");
    expect(revalidate).toContain("await loadMessages(activeId)");
    expect(setup).toContain("await revalidateUnlockedMessages()");
    expect(unlock).toContain("await revalidateUnlockedMessages()");
  });

  it("refreshes a missing backup before reporting that no backup exists", () => {
    const readIdx = unlock.indexOf("keyData = await readOwnKeys()");
    const missingIdx = unlock.indexOf('"No key backup found"');
    expect(readIdx).toBeGreaterThan(-1);
    expect(missingIdx).toBeGreaterThan(readIdx);
    expect(unlock).toContain("setServerPublicKeys(keyData.publicKeys)");
  });
});
