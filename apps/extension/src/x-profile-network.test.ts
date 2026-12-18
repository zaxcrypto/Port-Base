import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { asXProfilePayload, isXProfileFetchMessage, X_PROFILE_FETCH_MESSAGE } from "./x-profile-shared.ts";
import { createXProfileService, xProfileEndpointUrl } from "./x-profile-service.ts";

const widgetSrc = readFileSync(new URL("./x-profile-widget.ts", import.meta.url), "utf8");
const contentSrc = readFileSync(new URL("./content.ts", import.meta.url), "utf8");
const backgroundSrc = readFileSync(new URL("./background.ts", import.meta.url), "utf8");

const PAYLOAD = {
  connected: true,
  addresses: { baseMainnet: "0x2dF9C51d9909Faa8b3e33fc1508ea316a1417FF4", arcTestnet: null },
  isPrivate: false,
  pendingCount: 0,
  pendingItems: [],
};

test("xProfileEndpointUrl carries the network mode and defaults to mainnet", () => {
  const main = new URL(xProfileEndpointUrl("https://fazer.pro", "alice"));
  assert.equal(main.searchParams.get("networkMode"), "mainnet");
  const test = new URL(xProfileEndpointUrl("https://fazer.pro", "alice", null, "testnet"));
  assert.equal(test.searchParams.get("networkMode"), "testnet");
  assert.equal(test.searchParams.get("handle"), "alice");
});

test("isXProfileFetchMessage validates networkMode and rejects bad values", () => {
  assert.equal(isXProfileFetchMessage({ type: X_PROFILE_FETCH_MESSAGE, handle: "alice", networkMode: "testnet" }), true);
  assert.equal(isXProfileFetchMessage({ type: X_PROFILE_FETCH_MESSAGE, handle: "alice" }), true);
  assert.equal(isXProfileFetchMessage({ type: X_PROFILE_FETCH_MESSAGE, handle: "alice", networkMode: "devnet" }), false);
  assert.equal(isXProfileFetchMessage({ type: X_PROFILE_FETCH_MESSAGE, handle: "alice", networkMode: 1 }), false);
});

test("asXProfilePayload defaults a missing networkMode to mainnet", () => {
  const payload = asXProfilePayload(PAYLOAD);
  assert.equal(payload?.networkMode, "mainnet");
  const testnet = asXProfilePayload({ ...PAYLOAD, networkMode: "testnet" });
  assert.equal(testnet?.networkMode, "testnet");
});

function serviceHarness() {
  const calls: { handle: string; xUserId: string | null; networkMode: string }[] = [];
  const service = createXProfileService({
    fetcher: async (handle, xUserId, networkMode) => {
      calls.push({ handle, xUserId, networkMode });
      return { status: 200, body: { ...PAYLOAD, networkMode } };
    },
    readSession: async () => undefined,
    writeSession: async () => undefined,
    now: () => 1_000,
  });
  return { service, calls };
}

test("mainnet and testnet cache entries never satisfy each other", async () => {
  const { service, calls } = serviceHarness();
  const main = await service.get("alice", null, "mainnet");
  const test = await service.get("alice", null, "testnet");
  assert.equal(main.cached, false);
  assert.equal(test.cached, false, "testnet must fetch its own payload");
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map((c) => c.networkMode), ["mainnet", "testnet"]);
  const again = await service.get("alice", null, "testnet");
  assert.equal(again.cached, true, "same mode hits the scoped cache");
  assert.equal(calls.length, 2);
});

test("the widget fetches under the extension mode and re-renders on setNetworkMode", () => {
  assert.ok(widgetSrc.includes("let networkMode: XProfileNetworkMode = deps.getNetworkMode?.()"));
  assert.ok(widgetSrc.includes("deps.sendRequest(next, xUserId, networkMode)"));
  assert.ok(widgetSrc.includes("setNetworkMode(mode: XProfileNetworkMode)"));
  assert.ok(widgetSrc.includes('if (next === networkMode) return;'));
  // Chain badge + Testnet pill wiring.
  assert.ok(widgetSrc.includes("badgedTokenEl(item, 28, \"token\")"));
  assert.ok(widgetSrc.includes("badgedTokenEl(item, 24, \"chip\")"));
  assert.ok(widgetSrc.includes('badge.src = networkMode === "testnet" ? ARC_CHAIN_ICON_URI : BASE_CHAIN_ICON_URI'));
  assert.ok(widgetSrc.includes('networkMode === "testnet" && ') || widgetSrc.includes('networkMode === "testnet") head.append(modePill'));
  assert.ok(widgetSrc.includes('if (networkMode === "testnet") headButton.append(modePill'));
  assert.ok(widgetSrc.includes(".chain-badge {"));
});

test("the content script and worker thread the network mode end to end", () => {
  assert.ok(contentSrc.includes("getNetworkMode: () => sync.networkMode"));
  assert.ok(contentSrc.includes("xProfileWidget?.setNetworkMode(sync.networkMode)"));
  assert.ok(contentSrc.includes("xProfileFetchMessage(handle, xUserId, networkMode)"));
  assert.ok(backgroundSrc.includes("message.networkMode ?? unifiedState.networkMode"));
  assert.ok(backgroundSrc.includes("xProfileEndpointUrl(WEB_ORIGIN, handle, xUserId, networkMode)"));
});
