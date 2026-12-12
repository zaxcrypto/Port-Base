import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@upstash/qstash", () => ({
  Client: vi.fn(),
  Receiver: vi.fn(),
}));

import {
  CHAIN_SYNC_MAX_HOPS,
  chainSyncHopDelay,
  chainSyncJobRequest,
  chainSyncShouldContinue,
} from "./chain-sync-jobs";

const src = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

describe("chain-sync hop chain", () => {
  it("starts hot for fast chains and cools to a flat 8 minutes", () => {
    expect(chainSyncHopDelay(0)).toBe(15);
    expect(chainSyncHopDelay(1)).toBe(30);
    expect(chainSyncHopDelay(2)).toBe(60);
    expect(chainSyncHopDelay(3)).toBe(120);
    expect(chainSyncHopDelay(4)).toBe(240);
    expect(chainSyncHopDelay(5)).toBe(480);
    expect(chainSyncHopDelay(29)).toBe(480);
  });

  it("covers roughly 3.5 hours across the hop budget", () => {
    let total = 0;
    for (let hop = 0; hop < CHAIN_SYNC_MAX_HOPS; hop += 1) total += chainSyncHopDelay(hop);
    expect(total).toBeGreaterThan(3 * 3_600);
    expect(total).toBeLessThan(5 * 3_600);
  });

  it("continues only while non-terminal rows remain within the hop budget", () => {
    expect(chainSyncShouldContinue({ bridgePending: 1, gatewayPending: 0, hop: 0 })).toBe(true);
    expect(chainSyncShouldContinue({ bridgePending: 0, gatewayPending: 2, hop: 3 })).toBe(true);
    expect(chainSyncShouldContinue({ bridgePending: 0, gatewayPending: 0, hop: 0 })).toBe(false);
    expect(chainSyncShouldContinue({ bridgePending: 1, gatewayPending: 1, hop: CHAIN_SYNC_MAX_HOPS })).toBe(false);
  });

  it("builds a deterministic QStash request that converges overlapping chains", () => {
    const req = chainSyncJobRequest({ site: "https://fazer.pro", mode: "testnet", hop: 2, delaySeconds: 60.9 });
    expect(req.url).toBe("https://fazer.pro/api/jobs/chain-sync");
    expect(req.body).toEqual({ mode: "testnet", hop: 2 });
    expect(req.delay).toBe(60);
    expect(req.deduplicationId).toBe("chainsync-testnet-2");
    expect(req.retries).toBe(3);
  });

  it("never leaves a negative delay", () => {
    expect(chainSyncJobRequest({ site: "https://fazer.pro", mode: "mainnet", hop: 0, delaySeconds: -5 }).delay).toBe(0);
  });
});

describe("polling elimination", () => {
  it("the bridge sweeper carries no interval or timer anymore", () => {
    const sweeper = src("src/lib/bridge-sweeper.ts");
    expect(sweeper).not.toContain("setInterval");
    expect(sweeper).not.toContain("ensureBridgeSweeperRunning");
    expect(sweeper).not.toContain("sweeperTimer");
  });

  it("nothing in lib or api references the removed in-process sweeper", () => {
    for (const rel of [
      "src/app/api/bridge/burn/route.ts",
      "src/app/api/bridge/stream/route.ts",
      "src/lib/claim-bridge.ts",
    ]) {
      expect(src(rel)).not.toContain("ensureBridgeSweeperRunning");
    }
  });

  it("the circle webhook handler nudges both sweeps and arms the hop chain on terminal transactions", () => {
    const handler = src("src/lib/circle-webhook-handler.ts");
    expect(handler).toContain("sweepPendingBridgeMints");
    expect(handler).toContain("sweepPendingGatewayRows");
    expect(handler).toContain("armChainSync");
    expect(handler).toContain("CIRCLE_DONE.has(details.state)");
  });

  it("burn, gateway deposit and gateway mint routes arm the hop chain", () => {
    expect(src("src/app/api/bridge/burn/route.ts")).toContain("armChainSync");
    expect(src("src/app/api/gateway/deposit/route.ts")).toContain("armChainSync");
    expect(src("src/app/api/gateway/mint/route.ts")).toContain("armChainSync");
  });
});
