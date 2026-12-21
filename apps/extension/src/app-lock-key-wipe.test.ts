import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chatKeyMirrorBlockedByLock } from "./fazer-sync.ts";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

describe("app lock mirrored key wipe", () => {
  it("blocks mirroring only while the lock hint is engaged", () => {
    assert.equal(chatKeyMirrorBlockedByLock({ locked: true }), true);
    assert.equal(chatKeyMirrorBlockedByLock({ locked: false }), false);
    assert.equal(chatKeyMirrorBlockedByLock(null), false);
  });

  it("mirror wipes the extension key immediately even while another mirror run is in flight", () => {
    const source = read("./fazer-sync.ts");
    const lockCheck = source.indexOf("chatKeyMirrorBlockedByLock(readLocalAppLock())");
    const inFlightGuard = source.indexOf("if (mirroring) return;");
    const vaultRead = source.indexOf("readActiveUnlockedChatKey()", inFlightGuard);
    assert.ok(lockCheck > 0, "mirror never evaluates the app lock state");
    assert.ok(inFlightGuard > lockCheck, "lock wipe check must run before the in-flight mirroring guard");
    assert.ok(vaultRead > inFlightGuard, "vault read must happen after both lock check and mirroring guard");
    const lockBranch = source.slice(lockCheck, inFlightGuard);
    assert.ok(
      lockBranch.includes("syncExtensionCallKey(null)"),
      "locked branch does not wipe the mirrored key through the session broker",
    );
    assert.ok(source.includes("generation !== mirrorGeneration"), "in-flight mirror generation check missing");
  });

  it("background worker and offscreen clear keys immediately when APP_LOCK_SYNC_KEY becomes locked", () => {
    const bg = read("./background.ts");
    const offscreen = read("./offscreen.ts");
    assert.ok(bg.includes("APP_LOCK_SYNC_KEY in changes"), "background storage listener ignores APP_LOCK_SYNC_KEY");
    assert.ok(bg.includes("wipeChatKeyMaterialOnAppLock"), "background app-lock wipe helper missing");
    assert.ok(bg.includes("OFFSCREEN_WIPE_KEYS_MESSAGE"), "background never notifies offscreen to wipe keys");
    assert.ok(offscreen.includes("OFFSCREEN_WIPE_KEYS_MESSAGE"), "offscreen never handles key wipe message");
    assert.ok(offscreen.includes("session.keyRecord = null"), "offscreen never clears keyRecord in memory");
    assert.ok(offscreen.includes("session.signalKey = null"), "offscreen never clears signalKey in memory");
  });

  it("mirror re-evaluates immediately on lock and unlock events", () => {
    const source = read("./fazer-sync.ts");
    assert.match(source, /const refreshMirror = \(\) => \{\s*lastSyncedCallKeySignature = undefined;\s*void mirror\(\);/);
    assert.ok(source.includes('window.addEventListener(APP_LOCK_EVENT, refreshMirror)'));
    assert.ok(source.includes('window.addEventListener(APP_LOCK_EXTERNAL_EVENT, refreshMirror)'));
  });

  it("broker refuses to serve the mirrored key while any synced hint is locked", () => {
    const source = read("./background.ts");
    const broker = source.indexOf("type === OFFSCREEN_GET_KEY_MESSAGE");
    assert.ok(broker > 0, "key broker missing");
    const section = source.slice(broker, broker + 4000);
    assert.ok(section.includes("APP_LOCK_SYNC_KEY"), "broker never reads the app lock sync hint");
    assert.ok(section.includes("lockHint?.locked === true"), "broker never checks the locked flag");
    const refusal = source.indexOf("lockHint?.locked === true", broker);
    const refusalBranch = source.slice(refusal, refusal + 500);
    assert.ok(refusalBranch.includes("keyRecord: null"), "locked broker branch still serves the key");
  });

  it("sign-out wipe of the mirrored key is still present", () => {
    const source = read("./background.ts");
    assert.ok(source.includes("chrome.storage.session.remove(EXTENSION_CALL_KEY_STORAGE_KEY)"));
    assert.ok(source.includes("chrome.storage.local.remove(EXTENSION_CALL_KEY_STORAGE_KEY)"), "legacy local cleanup missing");
  });

  it("load visibility and unlock force sync, key mirroring, ownership, and call-state republish", () => {
    const source = read("./fazer-sync.ts");
    assert.match(source, /document.addEventListener\("visibilitychange", \(\) => \{\s*if \(document.visibilityState === "visible"\) refreshMirror\(\);/);
    assert.ok(source.includes("resyncAfterLifecycleEvent"), "lifecycle resync helper missing");
    assert.ok(source.includes("writeSync(true)"), "lifecycle events do not force the sync write");
    assert.ok(source.includes("requestCallStateResync"), "live call state republish is not requested");
    assert.ok(source.includes("resyncExtensionCallOwner"), "extension call ownership is not re-queried");
    const webProvider = readFileSync(new URL("../../../apps/web/src/features/chat/calls/call-context.tsx", import.meta.url), "utf8");
    assert.ok(webProvider.includes('window.addEventListener("fazer:call-state-resync"'));
  });
});

describe("app lock twin-sync hint mirror", () => {
  it("handleProxyRequest mirrors APP_LOCK_SYNC_KEY to storage on verify and lock", () => {
    const bg = read("./background.ts");
    const verify = bg.indexOf('pathname === "/api/security/app-lock/verify"');
    const lock = bg.indexOf('pathname === "/api/security/app-lock/lock"');
    assert.ok(verify > 0, "verify branch missing");
    assert.ok(lock > verify, "lock branch missing");
    const verifySection = bg.slice(verify, lock);
    assert.ok(
      verifySection.includes("APP_LOCK_SYNC_KEY") && verifySection.includes("locked: false"),
      "verify success does not write the unlocked APP_LOCK_SYNC_KEY hint",
    );
    const lockSection = bg.slice(lock, lock + 1200);
    assert.ok(
      lockSection.includes("APP_LOCK_SYNC_KEY") && lockSection.includes("locked: true"),
      "lock success does not write the locked APP_LOCK_SYNC_KEY hint",
    );
  });
});
