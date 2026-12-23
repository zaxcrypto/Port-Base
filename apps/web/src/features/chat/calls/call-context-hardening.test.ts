import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "vitest";
import { isMonotonicCallTransition } from "./call-sync-guard";

const source = readFileSync(new URL("./call-context.tsx", import.meta.url), "utf8");
const logSource = readFileSync(new URL("./call-log.ts", import.meta.url), "utf8");

describe("call context cross-surface hardening", () => {
  it("does not turn a lost accept response into a hangup or a missing peer key into a PIN request", () => {
    const failure = source.slice(source.indexOf('if (acceptResult.status === "accept_failed"'), source.indexOf("signalKeyRef.current = acceptResult.key"));
    assert.ok(failure.includes('toast.error("Could not answer")'));
    assert.ok(!failure.includes("endRemote("));
    const missing = source.slice(source.indexOf('if (acceptResult.status === "key_missing"'), source.indexOf('if (acceptResult.status === "accept_failed"'));
    assert.match(missing, /e2eeStatusRef.current === "ready"[\s\S]*?return;[\s\S]*?requestE2eeUnlock\(\)/);
  });

  it("keeps a passive wallet panel out of media setup even before owner discovery", () => {
    assert.ok(source.includes('if (isWalletPanel() && call.status === "accepted") return;'));
    assert.ok(source.includes("const inHandshake = ownsMedia &&"));
    assert.ok(source.includes("if (!wantsPoll || !ownsMedia) return;"));
    const timeout = source.slice(source.indexOf("const hardTimeout"), source.indexOf("}, HANDSHAKE_TIMEOUT_MS)"));
    assert.match(timeout, /!canEnforceAutomaticEnd\([\s\S]*?hasLocalEngine:\s*Boolean\(engineRef\.current\)[\s\S]*?void endRemote/);
    assert.ok(!timeout.includes("toast.error"));
  });

  it("issue #105: keeps passive panel ownership across /wallet navigation and validates parent owner bridge", () => {
    assert.ok(source.includes("isPinnedExtensionOrigin(window.location.ancestorOrigins?.[0])"));
    assert.ok(source.includes('if (event.source !== window.parent || event.origin !== ancestor) return;'));
    assert.ok(source.includes('if (msg.type !== "fazer/call-owner/state") return;'));
    assert.ok(source.includes("bridgeOwnerController.applyMessage("));
    assert.ok(
      source.includes(
        "if (isWalletPanel() && (bridgeOwnerController.isUnconfirmed() || !engineRef.current)) return;",
      ),
    );
  });

  it("never lets a ringing ledger response downgrade accept progress", () => {
    assert.ok(source.includes('json.call.status === "ringing"'));
    assert.ok(source.includes("acceptInFlightRef.current === current.id"));
    assert.ok(source.includes("isMonotonicCallTransition(phaseRef.current, incomingPhase, true)"));
    // A ringing ledger response maps to the "incoming" rung (rank 1), so the monotonic guard
    // holds exactly when connecting, active, or ended can never regress back to it.
    assert.equal(isMonotonicCallTransition("connecting", "incoming", true), false);
    assert.equal(isMonotonicCallTransition("active", "incoming", true), false);
    assert.equal(isMonotonicCallTransition("ended", "incoming", true), false);
    assert.equal(isMonotonicCallTransition("incoming", "incoming", true), true);
  });

  it("publishes connecting state immediately from the accepting tab", () => {
    const guardStart = source.indexOf("A mirrored accepted/connecting call is display-only");
    const guardEnd = source.indexOf("publishExtensionCallState(", guardStart);
    const guard = source.slice(guardStart, guardEnd);
    assert.ok(guard.includes("acceptInFlightRef.current !== call.id"));
  });

  it("flushes the live extension snapshot when the Fazer tab is hidden", () => {
    assert.ok(source.includes('document.visibilityState === "hidden"'));
    assert.ok(source.includes('document.addEventListener("visibilitychange", onVisibilityFlush)'));
    assert.ok(source.includes("publishCurrentExtensionCallState()"));
  });

  it("publishes incoming call state synchronously in showIncoming without waiting for useEffect", () => {
    const start = source.indexOf("const showIncoming = useCallback(");
    const end = source.indexOf("const answerIncomingCallById = useCallback(", start);
    const body = source.slice(start, end);
    assert.ok(body.includes("hadLiveCallRef.current = true;"));
    assert.ok(body.includes("if (extensionOwnedCallId() !== live.id)"));
    assert.ok(body.includes("publishExtensionCallState("));
    assert.ok(body.includes('phase: "incoming"'));
  });

  it("clears orb and OS notification synchronously on teardown and handles sw call-ended pushes", () => {
    const swSource = readFileSync(new URL("../../../../public/sw.js", import.meta.url), "utf8");
    assert.ok(swSource.includes('action: "ENDED"'));
    assert.ok(source.includes('if (data.action === "ENDED")'));

    const teardownStart = source.indexOf("const teardown = useCallback(");
    const teardownEnd = source.indexOf("const sendSignal = useCallback(", teardownStart);
    const teardownBody = source.slice(teardownStart, teardownEnd);
    assert.ok(teardownBody.includes("dismissCallOsNotification(terminalCallId);"));
    assert.ok(teardownBody.includes("publishExtensionCallState(null);"));

    const islandSource = readFileSync(new URL("./call-island.tsx", import.meta.url), "utf8");
    assert.ok(islandSource.includes('document.addEventListener("visibilitychange", onVisibilityChange)'));
    assert.ok(islandSource.includes("if (!document.hidden) stopTitleFlash();"));
  });

  it("carries actionable accept failure labels through the extension snapshot", () => {
    assert.ok(logSource.includes("errorLabel?: string"));
    assert.ok(source.includes('errorLabel: "Microphone permission required"'));
    assert.ok(source.includes('errorLabel: "Unlock chat to answer"'));
  });
});

describe("call island shell alignment", () => {
  it("mirrors the asymmetric AppShell columns over main across md/lg/xl", () => {
    const islandSource = readFileSync(new URL("./call-island.tsx", import.meta.url), "utf8");
    assert.ok(islandSource.includes("mx-auto flex w-full max-w-[1380px] justify-center px-0 md:px-6 lg:px-6 xl:px-8 md:gap-6 lg:gap-8 xl:gap-12 pointer-events-none"));
    assert.ok(islandSource.includes("hidden w-[76px] xl:w-[252px] shrink-0 md:block"));
    assert.ok(islandSource.includes("relative min-w-0 flex-1 md:max-w-lg pointer-events-none"));
    assert.ok(islandSource.includes("hidden w-[310px] xl:w-[340px] shrink-0 lg:block"));
  });
});
