import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("Bridge History data loading", () => {
  const src = readFileSync(resolve(__dirname, "bridge-history-drawer.tsx"), "utf8");
  const routeSrc = readFileSync(resolve(__dirname, "../app/api/bridge/history/route.ts"), "utf8");

  it("sends credentials and the selected network mode on every history API call", () => {
    expect(src).toContain("useNetworkMode");
    expect(src).toContain("networkModeHeaders(undefined, networkMode)");
    expect(src).toContain('networkModeHeaders({ "Content-Type": "application/json" }, networkMode)');
    expect((src.match(/credentials: "include"/g) ?? []).length).toBeGreaterThanOrEqual(4);
    expect((src.match(/networkModeHeaders\(/g) ?? []).length).toBeGreaterThanOrEqual(4);
  });

  it("resets and refetches when the network mode changes", () => {
    expect(src).toContain("previousNetworkModeRef");
    expect(src).toContain("subscribeNetworkMode");
    expect(src).toContain("setTransfers([]);");
    expect(src).toContain("setHasLoaded(false);");
    expect(src).toContain("requestHistory");
  });

  it("invalidates open and closed history state when a bridge completes", () => {
    expect(src).toContain("BRIDGE_HISTORY_REFRESH_EVENT");
    expect(src).toContain("bridgeHistoryRefreshMode(event)");
    expect(src).toContain('window.addEventListener(BRIDGE_HISTORY_REFRESH_EVENT, onHistoryRefresh)');
    expect(src).toContain("void fetchHistory(1, { background: true });");
  });

  it("renders granular progress states plus fee and explorer details", () => {
    for (const label of ["Burning", "Attesting", "Minting", "Completed", "Action Needed"]) {
      expect(src).toContain(`"${label}"`);
    }
    expect(src).toContain("tx.displayStatus");
    expect(src).toContain('label: "Network Fee"');
    expect(src).toContain('label: "Fazer Fee"');
    expect(src).toContain("tx.burnExplorerUrl");
    expect(src).toContain("tx.mintExplorerUrl");
    expect(src).toContain('aria-label={`Open ${item.label} in explorer`}');
    expect(src).toContain("new Date(tx.createdAt).toLocaleString()");
  });

  it("keeps the server query mode-filtered and exact rather than two-decimal rounded", () => {
    expect(routeSrc).toContain("eq(bridgeTransfers.networkMode, mode)");
    expect(routeSrc).toContain("serializeBridgeTransferForHistory");
    expect(routeSrc).not.toContain(".toFixed(2)");
    expect(routeSrc).not.toContain("Number(t.amountUnits)");
  });
});
