import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "vitest";
import { isMonotonicCallTransition } from "./call-sync-guard";

const source = readFileSync(new URL("./call-context.tsx", import.meta.url), "utf8");
const logSource = readFileSync(new URL("./call-log.ts", import.meta.url), "utf8");

describe("call context cross-surface hardening", () => {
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

  it("carries actionable accept failure labels through the extension snapshot", () => {
    assert.ok(logSource.includes("errorLabel?: string"));
    assert.ok(source.includes('errorLabel: "Microphone permission required"'));
    assert.ok(source.includes('errorLabel: "Unlock chat to answer"'));
  });
});

describe("call island shell alignment", () => {
  it("mirrors the asymmetric AppShell columns over main on xl", () => {
    const islandSource = readFileSync(new URL("./call-island.tsx", import.meta.url), "utf8");
    assert.ok(islandSource.includes("mx-auto flex w-full max-w-[1380px] justify-center px-0 xl:px-8 xl:gap-12 pointer-events-none"));
    assert.ok(islandSource.includes("hidden w-[252px] shrink-0 xl:block"));
    assert.ok(islandSource.includes("relative min-w-0 flex-1 xl:max-w-lg pointer-events-none"));
    assert.ok(islandSource.includes("hidden w-[340px] shrink-0 xl:block"));
  });
});
