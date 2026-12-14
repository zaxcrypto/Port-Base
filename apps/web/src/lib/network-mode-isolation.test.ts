import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const useApiSrc = readFileSync(join(__dirname, "api", "use-api.ts"), "utf8");
const liveWalletSrc = readFileSync(join(__dirname, "use-live-wallet.ts"), "utf8");
const sharedFetchSrc = readFileSync(join(__dirname, "api", "shared-fetch.ts"), "utf8");
const networkModeRouteSrc = readFileSync(
  join(__dirname, "..", "app", "api", "settings", "network-mode", "route.ts"),
  "utf8",
);

/**
 * Pins the testnet <-> mainnet isolation contract: cross-mode data must never render,
 * in-flight responses from the previous mode must never apply, and the toggle itself
 * must survive transient upstream validation blips.
 */
describe("network mode isolation", () => {
  it("useApi stamps the network mode into state so the data's origin mode is known", () => {
    expect(useApiSrc).toContain("useState<{ version: number; mode: NetworkMode; remote: Remote<z.infer<S>> }>");
    expect(useApiSrc).toContain("setState({ version, mode, remote:");
  });

  it("mode-isolated readers never carry another mode's data over the toggle", () => {
    expect(useApiSrc).toContain("if (modeIsolated && state.mode !== mode) {");
    // The mismatch branch yields a fresh loading state instead of the stale ready payload.
    const branch = useApiSrc.slice(useApiSrc.indexOf("if (modeIsolated && state.mode !== mode)"));
    expect(branch.slice(0, 400)).toContain('remote = { status: "loading" }');
  });

  it("every settle path only keeps prior data when it belongs to the same mode", () => {
    // One guard per settle path: the stale-read drop branch, the failure branch, and the
    // stale-while-revalidate instant-serve branch. Any new path that applies or keeps wallet
    // data must carry the same isolation or cross-mode balances could render.
    const matches = useApiSrc.match(/s\.remote\.status === "ready" && \(!modeIsolated \|\| s\.mode === mode\)/g);
    expect(matches?.length).toBe(3);
  });

  it("the wallet hook opts into strict mode isolation", () => {
    expect(liveWalletSrc).toContain("modeIsolated: true");
  });

  it("switching modes clears every subscriber's chain rows immediately", () => {
    const handler = liveWalletSrc.slice(liveWalletSrc.indexOf("subscribeNetworkMode(() => {"));
    expect(handler.slice(0, 900)).toContain("for (const sub of subscribers) sub.onMultiChain({});");
  });

  it("late SSE balance events tagged for another mode are dropped", () => {
    expect(liveWalletSrc).toContain("if (data.networkMode && data.networkMode !== readNetworkMode()) return;");
  });

  it("a balance refresh that started before the toggle cannot apply after it", () => {
    expect(liveWalletSrc).toContain("const refreshMode = readNetworkMode();");
    expect(liveWalletSrc).toContain("if (readNetworkMode() !== refreshMode) {");
  });

  it("forceReload validates the response mode before applying it", () => {
    expect(liveWalletSrc).toContain("parsed.data.networkMode === readNetworkMode()");
  });

  it("the shared fetch layer partitions cache and in-flight keys by network mode", () => {
    expect(sharedFetchSrc).toContain("return `${readNetworkMode()}:${url}`;");
  });

  it("the mode toggle survives transient Circle validation blips for existing wallets", () => {
    expect(networkModeRouteSrc).toContain("failOpenValidationOnUpstreamError: true");
  });
});

describe("wallet data consumers all opt into mode isolation", () => {
  it.each([
    "app/receive/page.tsx",
  ])("%s passes modeIsolated", (rel) => {
    const src = readFileSync(join(__dirname, "..", ...rel.split("/")), "utf8");
    const callSites = src.match(/useApi\("\/api\/wallet", walletResponse, \{[^}]*\}\)/g) ?? [];
    expect(callSites.length).toBeGreaterThan(0);
    for (const call of callSites) expect(call).toContain("modeIsolated: true");
  });

  it("setup flow provisions both rails via /api/wallet/provision and never renders a raw address", () => {
    const src = readFileSync(join(__dirname, "..", "app/setup/setup-flow.tsx"), "utf8");
    expect(src).toContain('"/api/wallet/provision"');
    expect(src).not.toContain("shortAddress");
    expect(src).not.toMatch(/0x[0-9a-fA-F]/);
  });
});
