import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  WALLET_FETCH_TIMEOUT_MS,
  WALLET_REFRESH_TIMEOUT_MS,
  mergeMultiChainBalances,
} from "./use-live-wallet";
import { SESSION_FETCH_TIMEOUT_MS } from "./session-state";

const SRC = join(__dirname, "..");

describe("mergeMultiChainBalances", () => {
  it("keeps last-known values for chains missing from a partial update", () => {
    const prev = {
      arc: { usdc: 5, gas: 1 },
      base: { usdc: 2, gas: 0.5 },
    };
    const merged = mergeMultiChainBalances(prev, { base: { usdc: 3, gas: 0.4 } });
    expect(merged.arc).toEqual({ usdc: 5, gas: 1 });
    expect(merged.base).toEqual({ usdc: 3, gas: 0.4 });
  });

  it("handles a cold first update with no previous snapshot", () => {
    expect(mergeMultiChainBalances(null, { arc: { usdc: 1, gas: 0.2 } })).toEqual({
      arc: { usdc: 1, gas: 0.2 },
    });
    expect(mergeMultiChainBalances(undefined, { arc: { usdc: 1, gas: 0.2 } })).toEqual({
      arc: { usdc: 1, gas: 0.2 },
    });
  });

  it("still applies real zeros from a healthy read", () => {
    const prev = { arc: { usdc: 9, gas: 1 } };
    expect(mergeMultiChainBalances(prev, { arc: { usdc: 0, gas: 0 } }).arc).toEqual({
      usdc: 0,
      gas: 0,
    });
  });
});

describe("sidebar profile hydration + bounded session fetch", () => {
  const session = readFileSync(join(SRC, "components/session.tsx"), "utf8");
  const account = readFileSync(join(SRC, "components/account.tsx"), "utf8");
  const appNav = readFileSync(join(SRC, "components/app-nav.tsx"), "utf8");

  it("bounds /api/me so the loading skeleton can never stick", () => {
    expect(session).toContain("timeoutMs: SESSION_FETCH_TIMEOUT_MS");
    expect(SESSION_FETCH_TIMEOUT_MS).toBe(6_000);
  });

  it("persists the confirmed user summary for instant hydration", () => {
    expect(session).toContain("writeSessionUserCache(next.user)");
  });

  it("hydrates the sidebar pill from the cache while pending", () => {
    expect(account).toContain("useCachedSessionUser");
    expect(account).toContain("useShellBootstrap");
    expect(account).toContain("accountChrome(session, displayCachedUser)");
  });

  it("uses the verified server bootstrap on protected shells during SSR", () => {
    const bootstrap = readFileSync(join(SRC, "lib/server-shell-bootstrap.ts"), "utf8");
    expect(bootstrap).toContain("getRequestSession()");
    expect(bootstrap).toContain("evaluateAppLockAccess");
    // The bootstrap provider lives in the persistent (app) group layout now: it is
    // what actually renders the shell chrome once for every protected route.
    const groupLayout = readFileSync(join(SRC, "app/(app)/layout.tsx"), "utf8");
    expect(groupLayout).toContain("ShellBootstrapProvider");
    expect(groupLayout).toContain("readProtectedShellBootstrap");
    expect(session).toContain("serverBootstrapped");
  });

  it("pins the profile bar to the sidebar bottom without shrinking", () => {
    expect(appNav).toContain("mt-auto w-full shrink-0 pb-3");
  });
});

describe("wallet sync hardening", () => {
  const live = readFileSync(join(SRC, "lib/use-live-wallet.ts"), "utf8");
  const useApi = readFileSync(join(SRC, "lib/api/use-api.ts"), "utf8");
  const refreshRoute = readFileSync(join(SRC, "app/api/wallet/refresh/route.ts"), "utf8");
  const walletRoute = readFileSync(join(SRC, "app/api/wallet/route.ts"), "utf8");

  it("bounds the wallet GET and refresh POST, and never fetches bridge quotes", () => {
    expect(live).toContain("timeoutMs: WALLET_FETCH_TIMEOUT_MS");
    expect(live).toContain("WALLET_REFRESH_TIMEOUT_MS");
    expect(useApi).toContain("new AbortController()");
    expect(WALLET_FETCH_TIMEOUT_MS).toBe(12_000);
    expect(WALLET_REFRESH_TIMEOUT_MS).toBe(20_000);
    // Bridge quotes are strictly on-demand inside the bridge review step; the shared wallet
    // hook mounted on every page must never fetch them (multichain balances ride the SSE stream).
    expect(live).not.toContain('"/api/bridge/quote"');
  });

  it("aborts the stale in-flight refresh on take-over", () => {
    expect(live).toContain("refreshAbortRef.current?.abort()");
    expect(live).toContain("controller.signal");
  });

  it("keeps last-known balances when a chain RPC fails server-side", () => {
    expect(refreshRoute).toContain("wallet/refresh chain balance read failed");
    expect(refreshRoute).toContain("return null");
    expect(refreshRoute).toContain("e is readonly [CctpChainId");
  });

  it("logs structured failures instead of swallowing them silently", () => {
    expect(walletRoute).toContain("wallet chain-wallet list failed");
    expect(refreshRoute).toContain('log.warn("wallet/refresh chain balance read failed"');
  });
});
