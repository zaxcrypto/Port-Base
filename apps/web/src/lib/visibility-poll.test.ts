import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isPageVisible, startVisibilityGatedInterval } from "./visibility-poll";

const SRC = join(__dirname, "..");

type Listener = () => void;

function installFakeDocument(initial: "visible" | "hidden") {
  const listeners = new Set<Listener>();
  const doc = {
    visibilityState: initial as "visible" | "hidden",
    addEventListener: (name: string, fn: Listener) => {
      if (name === "visibilitychange") listeners.add(fn);
    },
    removeEventListener: (name: string, fn: Listener) => {
      if (name === "visibilitychange") listeners.delete(fn);
    },
    setState(next: "visible" | "hidden") {
      doc.visibilityState = next;
      for (const fn of [...listeners]) fn();
    },
    listenerCount: () => listeners.size,
  };
  vi.stubGlobal("document", doc);
  return doc;
}

describe("visibility-poll", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("isPageVisible defaults to visible without a document", () => {
    vi.stubGlobal("document", undefined);
    expect(isPageVisible()).toBe(true);
  });

  it("ticks on the interval while the tab is visible", () => {
    const doc = installFakeDocument("visible");
    const tick = vi.fn();
    const stop = startVisibilityGatedInterval(tick, 1_000);
    vi.advanceTimersByTime(3_000);
    expect(tick).toHaveBeenCalledTimes(3);
    stop();
    expect(doc.listenerCount()).toBe(0);
  });

  it("pauses ticks while the tab is hidden and resumes after", () => {
    const doc = installFakeDocument("hidden");
    const tick = vi.fn();
    const stop = startVisibilityGatedInterval(tick, 1_000);
    vi.advanceTimersByTime(5_000);
    expect(tick).not.toHaveBeenCalled();
    doc.setState("visible");
    // One immediate refresh on return, then regular cadence resumes.
    expect(tick).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2_000);
    expect(tick).toHaveBeenCalledTimes(3);
    stop();
  });

  it("does not fire the immediate refresh when the tab becomes hidden", () => {
    const doc = installFakeDocument("visible");
    const tick = vi.fn();
    const stop = startVisibilityGatedInterval(tick, 1_000);
    doc.setState("hidden");
    expect(tick).not.toHaveBeenCalled();
    vi.advanceTimersByTime(5_000);
    expect(tick).not.toHaveBeenCalled();
    stop();
  });

  it("cleanup stops both the interval and the visibility listener", () => {
    const doc = installFakeDocument("visible");
    const tick = vi.fn();
    const stop = startVisibilityGatedInterval(tick, 1_000);
    stop();
    vi.advanceTimersByTime(5_000);
    expect(tick).not.toHaveBeenCalled();
    doc.setState("hidden");
    doc.setState("visible");
    expect(tick).not.toHaveBeenCalled();
  });
});

describe("SSE-down fallback poll no longer fans out multichain RPC", () => {
  const live = readFileSync(join(SRC, "lib/use-live-wallet.ts"), "utf8");
  const fallbackBody = live
    .slice(live.indexOf("async function runFallbackPoll"), live.indexOf("function ensureFallbackPoll"))
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");

  it("fallback poll never calls /api/bridge/quote", () => {
    expect(fallbackBody).not.toContain("/api/bridge/quote");
  });

  it("fallback poll keeps the wallet and notifications pair", () => {
    expect(fallbackBody).toContain("/api/wallet");
    expect(fallbackBody).toContain("fetchUnreadProbe()");
    const probeBody = live
      .slice(live.indexOf("async function fetchUnreadProbe"), live.indexOf("function streamCarriesSnapshot"))
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n");
    expect(probeBody).toContain("/api/notifications?limit=1");
  });

  it("use-live-wallet never calls /api/bridge/quote on mount or reload", () => {
    const nonCommentLines = live
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n");
    expect(nonCommentLines).not.toContain("/api/bridge/quote");
  });
});

describe("visibility-gated active-flow pollers", () => {
  it("bridge transfer recovery polls are visibility-gated", () => {
    const bridge = readFileSync(join(SRC, "lib/bridge-context.tsx"), "utf8");
    expect(bridge).toContain("startVisibilityGatedInterval(() => void checkRecovery(), 12_000)");
    expect(bridge).toContain("startVisibilityGatedInterval(() => void poll(), 4_000)");
  });

  it("gateway indexing and mint polls are visibility-gated", () => {
    const gateway = readFileSync(join(SRC, "features/gateway/gateway-context.tsx"), "utf8");
    expect(gateway).toContain("startVisibilityGatedInterval(() => void refreshGateway(), 10_000)");
    expect(gateway).toContain("startVisibilityGatedInterval(() => void refreshGateway(), 8_000)");
  });

  it("claim polls are visibility-gated", () => {
    const claim = readFileSync(join(SRC, "app/claim/claim-flow.tsx"), "utf8");
    expect(claim).toContain("startVisibilityGatedInterval(reloadLink, 3_000)");
    expect(claim).toContain('document.visibilityState !== "visible"');
  });

  it("call signaling fallback poll is visibility-gated", () => {
    const calls = readFileSync(join(SRC, "features/chat/calls/call-context.tsx"), "utf8");
    expect(calls).toContain("new SignalFallbackScheduler({");
    expect(calls).toContain('isVisible: () => typeof document === "undefined" || document.visibilityState === "visible"');
  });

  it("active-call ledger polling stops while idle or connected and visibility refreshes only when visible", () => {
    const calls = readFileSync(join(SRC, "features/chat/calls/call-context.tsx"), "utf8");
    expect(calls).toContain("if (shouldPollActiveCallLedger(phaseRef.current)) {");
    expect(calls).not.toContain("if (phaseRef.current !== \"active\") {");
    expect(calls).toContain("if (document.visibilityState === \"visible\") void syncActiveCall();");
    expect(calls).toContain("document.removeEventListener(\"visibilitychange\", onVisibilityChange);");
  });
});
