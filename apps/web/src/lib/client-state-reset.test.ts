import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeSharedFetchCache, dedupedJson } from "@/lib/api/shared-fetch";
import { writeApiCache } from "@/lib/api/use-api";
import {
  BRIDGE_STORAGE_SUFFIX,
  loadScopedBridgeState,
  persistScopedBridgeState,
  type BridgeTxState,
} from "@/lib/bridge-context";
import {
  ACTIVE_USER_STORAGE_KEY,
  clearAllUserClientState,
  getActiveUserId,
  guardActiveUserSession,
  LEGACY_UNSCOPED_KEYS,
  onClientStateReset,
  readUserScopedJson,
  resetActiveUserGuardForTest,
  scopedUserKey,
  writeUserScopedJson,
} from "@/lib/client-state-reset";
import { EXPLICIT_LOGOUT_KEY, TMA_SIGNED_OUT_KEY } from "@/lib/telegram-web-app";
import {
  getCachedTwoFactorStatus,
  hydrateTwoFactorFromSession,
  resetTwoFactorStatusCache,
} from "@/lib/use-two-factor-status";

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

function makeBridgeTx(overrides: Partial<BridgeTxState> = {}): BridgeTxState {
  return {
    isActive: true,
    isCompleted: false,
    isFailed: false,
    currentStep: 3,
    sourceChainId: "solana",
    destChainId: "arc",
    sourceChain: "Solana",
    destChain: "Arc",
    amount: "6849.481694",
    receiveAmount: "6849.00",
    isManualClaim: false,
    startTime: Date.now(),
    burnTxHash: "5xAbc123456789012345678901234567890123456789012345678901234567890",
    ...overrides,
  };
}

describe("cross-account client state isolation", () => {
  let ls: Storage;
  let ss: Storage;

  beforeEach(() => {
    ls = makeMemoryStorage();
    ss = makeMemoryStorage();
    vi.stubGlobal("window", { localStorage: ls, sessionStorage: ss });
    vi.stubGlobal("localStorage", ls);
    vi.stubGlobal("sessionStorage", ss);
    resetActiveUserGuardForTest();
    resetTwoFactorStatusCache();
  });

  afterEach(() => {
    resetActiveUserGuardForTest();
    resetTwoFactorStatusCache();
    vi.unstubAllGlobals();
  });

  it("User A bridge state -> Logout -> User B login sees clean bridge while preserving theme", async () => {
    ls.setItem("theme", "dark");
    guardActiveUserSession("user-a");

    // User A persists an active CCTP bridge, claim sessionStorage, and in-memory caches
    persistScopedBridgeState("user-a", makeBridgeTx());
    ss.setItem("fazer_claim_handle", "@alice");
    ss.setItem("fazer_claim_payment_id", "pay-123");
    ls.setItem("fazer_quick_actions_order_0xabc", '["send","bridge"]');
    writeApiCache("/api/me", { user: { id: "user-a" } });
    writeSharedFetchCache("/api/bridge/quote", { balances: { arc: { usdc: 6849 } } });
    hydrateTwoFactorFromSession({ twoFactorEnabled: true });
    ls.setItem("fazer:wallet-display:mainnet", "legacy-mainnet");
    ls.setItem("fazer:wallet-display:testnet", "legacy-testnet");
    ls.setItem("fazer:u:user-a:wallet-display:testnet", "user-scoped");

    expect(loadScopedBridgeState("user-a")?.amount).toBe("6849.481694");
    expect(getCachedTwoFactorStatus()?.enabled).toBe(true);

    const providerResetSpy = vi.fn();
    const unsub = onClientStateReset(providerResetSpy);

    // Logout
    clearAllUserClientState();
    ls.setItem(TMA_SIGNED_OUT_KEY, "1");
    ls.setItem(EXPLICIT_LOGOUT_KEY, "1");
    unsub();

    expect(providerResetSpy).toHaveBeenCalledTimes(1);
    expect(getActiveUserId()).toBeNull();
    expect(ls.getItem("theme")).toBe("dark");
    expect(ls.getItem(TMA_SIGNED_OUT_KEY)).toBe("1");
    expect(ls.getItem(EXPLICIT_LOGOUT_KEY)).toBe("1");
    expect(ls.getItem(scopedUserKey("user-a", BRIDGE_STORAGE_SUFFIX))).toBeNull();
    expect(ls.getItem("fazer:wallet-display:mainnet")).toBeNull();
    expect(ls.getItem("fazer:wallet-display:testnet")).toBeNull();
    expect(ls.getItem("fazer:u:user-a:wallet-display:testnet")).toBeNull();
    expect(ls.getItem("fazer_quick_actions_order_0xabc")).toBeNull();
    expect(ss.getItem("fazer_claim_handle")).toBeNull();
    expect(getCachedTwoFactorStatus()).toBeNull();

    // Shared fetch cache was wiped (must not serve User A's cached quote)
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ balances: { arc: { usdc: 1000 } } })));
    vi.stubGlobal("fetch", fetchMock);
    const nextQuote = await dedupedJson<{ balances: { arc: { usdc: number } } }>("/api/bridge/quote", { ttlMs: 30_000 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(nextQuote?.balances.arc.usdc).toBe(1000);

    // User B logs in -> completely clean bridge state
    guardActiveUserSession("user-b");
    expect(loadScopedBridgeState("user-b")).toBeNull();
  });

  it("preserves both explicit logout flags and device personalization preferences across client-state wipes", () => {
    ls.setItem(TMA_SIGNED_OUT_KEY, "1");
    ls.setItem(EXPLICIT_LOGOUT_KEY, "1");
    ls.setItem("fazer-palette-mainnet-v1", "purple");
    ls.setItem("fazer-palette-testnet-v1", "green");
    ls.setItem("fazer-toast-position", "top-middle");
    ls.setItem("fazer_quick_actions_order_0xabc", '["send"]');

    clearAllUserClientState();

    expect(ls.getItem(TMA_SIGNED_OUT_KEY)).toBe("1");
    expect(ls.getItem(EXPLICIT_LOGOUT_KEY)).toBe("1");
    expect(ls.getItem("fazer-palette-mainnet-v1")).toBe("purple");
    expect(ls.getItem("fazer-palette-testnet-v1")).toBe("green");
    expect(ls.getItem("fazer-toast-position")).toBe("top-middle");
    expect(ls.getItem("fazer_quick_actions_order_0xabc")).toBeNull();
  });

  it("Direct session switch (User A -> User B without logout) triggers User-ID Mismatch Guard", () => {
    ls.setItem("theme", "light");
    guardActiveUserSession("user-a");

    persistScopedBridgeState("user-a", makeBridgeTx());
    ss.setItem("fazer_claim_handle", "@alice");
    hydrateTwoFactorFromSession({ twoFactorEnabled: true });

    const providerResetSpy = vi.fn();
    const unsub = onClientStateReset(providerResetSpy);

    // User B signs in directly (e.g. OAuth switch / interrupted logout / shared WebView)
    const res = guardActiveUserSession("user-b");
    unsub();

    expect(res.switched).toBe(true);
    expect(providerResetSpy).toHaveBeenCalledTimes(1);
    expect(getActiveUserId()).toBe("user-b");
    expect(ls.getItem(ACTIVE_USER_STORAGE_KEY)).toBe("user-b");
    expect(ls.getItem("theme")).toBe("light");
    expect(ls.getItem(scopedUserKey("user-a", BRIDGE_STORAGE_SUFFIX))).toBeNull();
    expect(ss.getItem("fazer_claim_handle")).toBeNull();
    expect(getCachedTwoFactorStatus()).toBeNull();
    expect(loadScopedBridgeState("user-b")).toBeNull();
  });

  it("Purges legacy unscoped localStorage keys automatically on load", () => {
    ls.setItem("fazer_cctp_v2_bridge_tx_state", JSON.stringify(makeBridgeTx({ isCompleted: true })));
    ls.setItem("fazer_demo_vault_positions", "[]");
    ls.setItem("fazer_demo_wallet_created", "1");
    ls.setItem("fazer:wallet-display:mainnet", "legacy-mainnet");
    ls.setItem("fazer:wallet-display:testnet", "legacy-testnet");

    const state = loadScopedBridgeState("user-b");
    expect(state).toBeNull();

    for (const legacyKey of LEGACY_UNSCOPED_KEYS) {
      expect(ls.getItem(legacyKey)).toBeNull();
    }
  });

  it("Rejects and deletes scoped entries whose embedded userId does not match", () => {
    const key = scopedUserKey("user-b", BRIDGE_STORAGE_SUFFIX);
    ls.setItem(key, JSON.stringify({ userId: "user-a", data: makeBridgeTx() }));

    const result = readUserScopedJson<BridgeTxState>("user-b", BRIDGE_STORAGE_SUFFIX);
    expect(result).toBeNull();
    expect(ls.getItem(key)).toBeNull();
  });

  it("Never persists or re-hydrates stale completed CCTP bridge receipts", () => {
    guardActiveUserSession("user-a");
    persistScopedBridgeState("user-a", makeBridgeTx({ isActive: false, isCompleted: true }));
    expect(ls.getItem(scopedUserKey("user-a", BRIDGE_STORAGE_SUFFIX))).toBeNull();

    // Even if a completed state somehow existed in storage, loadScopedBridgeState purges it
    writeUserScopedJson("user-a", BRIDGE_STORAGE_SUFFIX, makeBridgeTx({ isActive: false, isCompleted: true }));
    expect(loadScopedBridgeState("user-a")).toBeNull();
    expect(ls.getItem(scopedUserKey("user-a", BRIDGE_STORAGE_SUFFIX))).toBeNull();
  });
});
