import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/dynamic-island-toast", () => ({ toast: { info: () => {}, error: () => {} } }));
vi.mock("@/components/floating-approval-sheet", () => ({ FloatingApprovalSheet: () => null }));
vi.mock("@/lib/client-state-reset", () => ({
  getActiveUserId: () => null,
  onActiveUserChange: () => () => {},
  onClientStateReset: () => () => {},
  purgeLegacyUnscopedKeys: () => {},
  readUserScopedJson: () => null,
  removeUserScopedKey: () => {},
  writeUserScopedJson: () => {},
}));
vi.mock("@/lib/on-another-site", () => ({ useOnAnotherSite: () => false }));
vi.mock("@/lib/use-approval", () => ({
  useApproval: () => ({ run: async () => null }),
  ApprovalStopped: class ApprovalStopped extends Error {
    constructor(public reason: string, message: string) { super(message); }
  },
  asksForApproval: () => false,
}));

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ApiError } from "@/lib/api/client";
import { ApprovalStopped } from "@/lib/use-approval";
import { BridgeServerError, classifyBridgeStartError } from "./bridge-context";

const ctxSrc = readFileSync(resolve(process.cwd(), "src/lib/bridge-context.tsx"), "utf8");
const burnSrc = readFileSync(resolve(process.cwd(), "src/app/api/bridge/burn/route.ts"), "utf8");
const viewSrc = readFileSync(resolve(process.cwd(), "src/components/cctp-bridge-view.tsx"), "utf8");

describe("classifyBridgeStartError - a throw never decides failure, certainty does", () => {
  it("a dropped connection mid-burn is reconnecting, never failed", () => {
    // The exact incident shapes: TypeErrors the fetch layer raises on a dropped mobile stream.
    for (const drop of [
      new TypeError("Failed to fetch"),
      new TypeError("Load failed"),
      new TypeError("Network request failed"),
      new Error("aborted"),
    ]) {
      expect(classifyBridgeStartError(drop)).toBe("reconnect");
    }
  });

  it("a 409 already-in-progress conflict means the burn exists - reconnecting", () => {
    expect(classifyBridgeStartError(new ApiError(409, "CONFLICT", "This bridge is already in progress"))).toBe("reconnect");
  });

  it("server 5xx is ambiguous - the burn may have executed before the crash", () => {
    expect(classifyBridgeStartError(new ApiError(500, "INTERNAL", "boom"))).toBe("reconnect");
    expect(classifyBridgeStartError(new ApiError(503, "SERVICE_UNAVAILABLE", "boom"))).toBe("reconnect");
  });

  it("an explicit server error line is a genuine failure - the row was deleted pre-broadcast", () => {
    expect(classifyBridgeStartError(new BridgeServerError("burn reverted"))).toBe("failure");
  });

  it("a definite pre-execution rejection is a genuine failure", () => {
    expect(classifyBridgeStartError(new ApiError(400, "INSUFFICIENT_BALANCE", "too poor"))).toBe("failure");
  });

  it("a cancelled approval is a clean reset with no failure and no reconnect", () => {
    expect(classifyBridgeStartError(new ApprovalStopped("cancelled", "Nothing was approved."))).toBe("reset");
  });
});

describe("burn stream wiring - the client learns the hash at broadcast time", () => {
  it("the server emits a broadcast line from the burn-hash callback, before the receipt wait", () => {
    expect(burnSrc).toContain('type: "broadcast"');
    const recordIdx = burnSrc.indexOf("recordEvmBurn = async");
    const broadcastIdx = burnSrc.indexOf('type: "broadcast"', recordIdx);
    expect(broadcastIdx).toBeGreaterThan(recordIdx);
  });

  it("the server heartbeats the stream so mobile carriers cannot kill it idle", () => {
    expect(burnSrc).toContain('type: "keepalive"');
    expect(burnSrc).toContain("setInterval(");
    expect(burnSrc).toContain("clearInterval(heartbeat)");
  });

  it("the client tolerates keepalive and malformed lines instead of throwing into the failure path", () => {
    expect(ctxSrc).toContain('if (ev.type === "keepalive") return;');
    expect(ctxSrc).toContain("} catch {");
    const handleIdx = ctxSrc.indexOf("const handleLine");
    const catchIdx = ctxSrc.indexOf("ev = JSON.parse(trimmed)", handleIdx);
    expect(catchIdx).toBeGreaterThan(handleIdx);
  });

  it("the client stores the broadcast hash immediately, shrinking the blind window to broadcast latency", () => {
    expect(ctxSrc).toContain('if (ev.type === "broadcast") {');
  });

  it("explicit server error lines throw the sentinel type, never a plain error", () => {
    expect(ctxSrc).toContain("throw new BridgeServerError(");
    expect(ctxSrc).not.toContain("throw new Error(ev.message");
  });
});

describe("recovery wiring - reconnecting replaces false failure", () => {
  it("the reconnecting state recovers through the idempotency-key status endpoint", () => {
    expect(ctxSrc).toContain("/api/bridge/burn/status?idempotencyKey=");
    expect(ctxSrc).toContain("isReconnecting: true");
  });

  it("not_found only becomes failure after a setup grace window - and says nothing moved", () => {
    expect(ctxSrc).toContain('json.state === "not_found" && Date.now() - startTime > 30_000');
    expect(ctxSrc).toContain("No funds moved");
  });

  it("a restored active-but-hashless state resumes in reconnecting after a reload", () => {
    expect(ctxSrc).toContain("restored.isActive && !restored.isFailed && !restored.burnTxHash");
  });

  it("the idempotencyKey is persisted in bridge state so recovery survives reloads", () => {
    expect(ctxSrc).toContain("initialState.idempotencyKey = idempotencyKey");
  });

  it("the view shows a calm reconnecting note instead of the destructive failure block", () => {
    expect(viewSrc).toContain("Reconnecting to check transfer status...");
    expect(viewSrc).toContain("txState.isReconnecting && !txState.isFailed && !txState.isCompleted");
  });

  it("the literal Connection lost false-failure copy is gone from the burn path", () => {
    expect(ctxSrc).not.toContain("Connection lost, check your network and try again.");
  });
});

describe("double-burn elimination", () => {
  const statusSrc = readFileSync(resolve(process.cwd(), "src/app/api/bridge/burn/status/route.ts"), "utf8");

  it("retryBridge never re-posts a burn - it only reattaches the stream or cleanly resets", () => {
    const retryIdx = ctxSrc.indexOf("const retryBridge");
    const retryBody = ctxSrc.slice(retryIdx, retryIdx + 1400);
    expect(retryBody).not.toContain("/api/bridge/burn");
    expect(retryBody).not.toContain("startBridge(");
    expect(retryBody).toContain("attachStream(");
  });

  it("the server still rejects duplicate in-progress keys and replays completed ones", () => {
    expect(burnSrc).toContain("This bridge is already in progress");
    expect(burnSrc).toContain('type: "burned"');
    expect(burnSrc).toContain("findBridgeTransferByKey");
  });

  it("the status endpoint is strictly scoped to the owning user - unknown keys answer not_found", () => {
    expect(statusSrc).toContain("findBridgeTransferByKey(db(), user.id,");
    expect(statusSrc).toContain('state: "not_found"');
    expect(statusSrc).toContain("requireUser");
  });

  it("recovery cannot resurrect a genuinely failed burn - the row is deleted pre-broadcast", () => {
    expect(burnSrc).toContain("deletePendingBridgeBurn(pendingBurnKey, mode)");
    const catchIdx = burnSrc.indexOf('sendLine({ type: "error"');
    const deleteIdx = burnSrc.indexOf("deletePendingBridgeBurn(pendingBurnKey)");
    expect(deleteIdx).toBeLessThan(catchIdx);
  });
});
