import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { isWalletPayloadForMode, seedMultichainFromPersisted } from "./use-live-wallet";
import {
  clearWalletBalanceCacheForTests,
  getWalletBalanceSnapshot,
  setWalletBalanceSnapshot,
} from "./wallet-balance-cache";
import {
  deleteWalletLkgSnapshotsForUser,
  readWalletLkgSnapshot,
  resetWalletLkgTableReadyForTests,
  writeWalletLkgSnapshot,
} from "./wallet-lkg-store";
import type { Database } from "@/db/client";

const SRC = join(__dirname, "..");

/** A mock Database that records every executed statement and otherwise succeeds. */
function mockDatabase() {
  const calls: unknown[] = [];
  const database = {
    execute: vi.fn(async (statement: unknown) => {
      calls.push(statement);
      return { rows: [] };
    }),
  } as unknown as Database;
  return { database, calls };
}

describe("seedMultichainFromPersisted", () => {
  it("fills chains memory lacks without overwriting chains memory already carries", () => {
    const memory = { arc: { usdc: 20, gas: 0.5 } };
    const persisted = {
      arc: { usdc: 9, gas: 0.1 },
      base: { usdc: 4, gas: 0.2 },
      arbitrum: { usdc: 1, gas: 0.1 },
    };
    const seed = seedMultichainFromPersisted(memory, persisted);
    expect(seed).not.toBeNull();
    // Live memory wins per-chain even where the persisted value differs...
    expect(seed!.arc).toEqual({ usdc: 20, gas: 0.5 });
    // ...and the seed only adds what memory never had.
    expect(seed!.base).toEqual({ usdc: 4, gas: 0.2 });
    expect(seed!.arbitrum).toEqual({ usdc: 1, gas: 0.1 });
  });

  it("seeds a completely empty memory from the persisted snapshot", () => {
    const persisted = { base: { usdc: 4, gas: 0.2 } };
    expect(seedMultichainFromPersisted(null, persisted)).toEqual(persisted);
    expect(seedMultichainFromPersisted({}, persisted)).toEqual(persisted);
  });

  it("returns null when the persisted snapshot is missing or empty", () => {
    expect(seedMultichainFromPersisted(null, null)).toBeNull();
    expect(seedMultichainFromPersisted(null, undefined)).toBeNull();
    expect(seedMultichainFromPersisted(null, {})).toBeNull();
  });

  it("returns null when the seed adds no chain memory does not already have", () => {
    const memory = { arc: { usdc: 20, gas: 0.5 }, base: { usdc: 4, gas: 0.2 } };
    const persisted = { arc: { usdc: 9, gas: 0.1 } };
    expect(seedMultichainFromPersisted(memory, persisted)).toBeNull();
  });
});

describe("writeWalletLkgSnapshot memory semantics", () => {
  beforeEach(() => {
    clearWalletBalanceCacheForTests();
    resetWalletLkgTableReadyForTests();
  });

  it("updates the in-memory L1 even when the database cannot persist", async () => {
    const noExecDb = {} as Database;
    await writeWalletLkgSnapshot(noExecDb, {
      userId: "u1",
      mode: "testnet",
      walletAddress: "0xABC",
      balance: "42.5",
      multichain: { arc: { usdc: 42.5, gas: 1 } },
      readAt: 1733000000000,
    });
    const mem = getWalletBalanceSnapshot("u1", "testnet");
    expect(mem?.balance).toBe("42.5");
    expect(mem?.multichain.arc).toEqual({ usdc: 42.5, gas: 1 });
    expect(mem?.balanceReadAt).toBe(1733000000000);
  });

  it("carries solana/evm pass-throughs forward instead of regressing them", async () => {
    const { database } = mockDatabase();
    await writeWalletLkgSnapshot(database, {
      userId: "u1",
      mode: "testnet",
      walletAddress: "0xABC",
      balance: "1",
      multichain: {},
      solanaAddress: "sol123",
      evmChainAddress: "0xevm",
    });
    expect(getWalletBalanceSnapshot("u1", "testnet")?.solanaAddress).toBe("sol123");
    // A later balance-only write (the REST read path) must not wipe the pass-throughs.
    await writeWalletLkgSnapshot(database, {
      userId: "u1",
      mode: "testnet",
      walletAddress: "0xABC",
      balance: "2",
    });
    const mem = getWalletBalanceSnapshot("u1", "testnet");
    expect(mem?.balance).toBe("2");
    expect(mem?.solanaAddress).toBe("sol123");
    expect(mem?.evmChainAddress).toBe("0xevm");
  });

  it("keeps the previous multichain map when a balance-only write arrives", async () => {
    const { database } = mockDatabase();
    await writeWalletLkgSnapshot(database, {
      userId: "u1",
      mode: "testnet",
      walletAddress: "0xABC",
      balance: "1",
      multichain: { arc: { usdc: 1, gas: 0.5 }, base: { usdc: 3, gas: 0.1 } },
    });
    await writeWalletLkgSnapshot(database, {
      userId: "u1",
      mode: "testnet",
      walletAddress: "0xABC",
      balance: "2",
    });
    const mem = getWalletBalanceSnapshot("u1", "testnet");
    expect(mem?.multichain.base).toEqual({ usdc: 3, gas: 0.1 });
  });

  it("merges partial multichain updates without dropping previously known healthy chains", async () => {
    const { database } = mockDatabase();
    await writeWalletLkgSnapshot(database, {
      userId: "u1",
      mode: "testnet",
      walletAddress: "0xABC",
      balance: "700",
      multichain: { base: { usdc: 3003.38, gas: 0.1 }, arc: { usdc: 700, gas: 0 } },
    });
    await writeWalletLkgSnapshot(database, {
      userId: "u1",
      mode: "testnet",
      walletAddress: "0xABC",
      balance: "700",
      multichain: { arc: { usdc: 700, gas: 0 } },
    });
    const mem = getWalletBalanceSnapshot("u1", "testnet");
    expect(mem?.multichain.base).toEqual({ usdc: 3003.38, gas: 0.1 });
    expect(mem?.multichain.arc).toEqual({ usdc: 700, gas: 0 });
  });
});

describe("deleteWalletLkgSnapshotsForUser", () => {
  beforeEach(() => resetWalletLkgTableReadyForTests());

  it("issues a best-effort DELETE for the user and never throws on failure", async () => {
    const { database, calls } = mockDatabase();
    await deleteWalletLkgSnapshotsForUser(database, "u1");
    // One CREATE TABLE probe plus the DELETE itself.
    expect(calls.length).toBe(2);
    const failing = { execute: vi.fn(async () => Promise.reject(new Error("db down"))) } as unknown as Database;
    resetWalletLkgTableReadyForTests();
    await expect(deleteWalletLkgSnapshotsForUser(failing, "u1")).resolves.toBeUndefined();
  });
});

describe("balance hydration regression pins", () => {
  it("the SSE stream persists fan-out snapshots through the Postgres-backed LKG store", () => {
    const stream = readFileSync(join(SRC, "app/api/wallet/stream/route.ts"), "utf8");
    // Both the mainnet and testnet legs must persist, or scale-to-zero instances keep
    // serving empty multichain maps on cold connects.
    expect(stream.match(/writeWalletLkgSnapshot/g)?.length).toBeGreaterThanOrEqual(3);
    expect(stream).toContain('import { readWalletLkgSnapshot, writeWalletLkgSnapshot } from "@/lib/wallet-lkg-store";');
  });

  it("the LKG upsert never overwrites a rich multichain map with an empty one", () => {
    const store = readFileSync(join(SRC, "lib/wallet-lkg-store.ts"), "utf8");
    expect(store).toContain("WHEN EXCLUDED.multichain_json = '{}'::jsonb THEN wallet_balance_snapshots.multichain_json");
    expect(store).toContain("ELSE wallet_balance_snapshots.multichain_json || EXCLUDED.multichain_json");
  });

  it("keeps Hero and Tokens list reading the same merged multichain map across multiple hooks", () => {
    const live = readFileSync(join(SRC, "lib/use-live-wallet.ts"), "utf8");
    const overview = readFileSync(join(SRC, "app/(app)/wallet/wallet-overview.tsx"), "utf8");
    const tabs = readFileSync(join(SRC, "components/wallet-tabs-section.tsx"), "utf8");
    expect(live).toContain("const baseline = seed ?? lastMultiChainSnapshot;");
    expect(overview).toContain("const effectiveMultiChain =");
    expect(overview).toContain("multiChainBalances: effectiveMultiChain,");
    expect(tabs).toContain("{ ...persistedSnapshot.multichain, ...multiChainBalances }");
  });

  it("balance-changing events invalidate the persisted LKG row, not just memory", () => {
    const events = readFileSync(join(SRC, "lib/wallet-events.ts"), "utf8");
    expect(events).toContain("deleteWalletLkgSnapshotsForUser");
    expect(events).toContain('envelope.kind === "balance"');
  });

  it("the client hydrates chain rows from the persisted display snapshot on cold loads", () => {
    const live = readFileSync(join(SRC, "lib/use-live-wallet.ts"), "utf8");
    expect(live).toContain("seedMultichainFromPersisted(lastMultiChainSnapshot, snap?.multichain)");
    expect(live).toContain("lastMultiChainSnapshot = seed;");
  });

  it("never renders the empty-wallet or faucet notice above the hero card on mainnet or testnet", () => {
    const overview = readFileSync(join(SRC, "app/(app)/wallet/wallet-overview.tsx"), "utf8");
    expect(overview).not.toContain("Wallet empty.");
    expect(overview).not.toContain("Get test USDC");
    expect(overview).not.toContain("Claim free test USDC.");
    expect(overview).not.toContain("Deposit USDC on Base to get started.");
    expect(overview).not.toContain("FAUCET_URL");
  });
});

describe("isWalletPayloadForMode", () => {
  it("rejects testnet payloads in mainnet mode and mainnet payloads in testnet mode", () => {
    expect(
      isWalletPayloadForMode(
        { wallet: { address: "0x1", blockchain: "BASE", balance: "10" }, networkMode: "mainnet" },
        "mainnet",
      ),
    ).toBe(true);
    expect(
      isWalletPayloadForMode(
        { wallet: { address: "0x1", blockchain: "ARC-TESTNET", balance: "3004.94" }, networkMode: "testnet" },
        "mainnet",
      ),
    ).toBe(false);
    expect(
      isWalletPayloadForMode(
        { wallet: { address: "0x1", blockchain: "ARC-TESTNET", balance: "3004.94" } },
        "mainnet",
      ),
    ).toBe(false);
    expect(
      isWalletPayloadForMode(
        { wallet: { address: "0x1", blockchain: "BASE", balance: "10" }, networkMode: "mainnet" },
        "testnet",
      ),
    ).toBe(false);
    expect(
      isWalletPayloadForMode(
        { wallet: { address: "0x1", blockchain: "BASE", balance: "10" } },
        "testnet",
      ),
    ).toBe(false);
    expect(
      isWalletPayloadForMode(
        { wallet: { address: "0x1", blockchain: "ARC-TESTNET", balance: "3004.94" }, networkMode: "testnet" },
        "testnet",
      ),
    ).toBe(true);
  });
});

describe("user-change reset ordering", () => {
  it("runs the reset as a layout effect declared before the hydration seed", () => {
    const liveWallet = readFileSync(join(SRC, "lib/use-live-wallet.ts"), "utf8");
    // The cold-load sequence mounts with walletUserId null and resolves to the user id in a
    // later commit, which fires the reset on the SAME user. As a passive effect it ran after
    // the hydration seed and wiped it; in layout order the reset clears first and the seed
    // refills pre-paint. Both effects must stay layout effects with the reset declared first.
    const resetIdx = liveWallet.indexOf("previousActiveUserRef.current = walletUserId");
    expect(resetIdx).toBeGreaterThan(-1);
    const effectStart = liveWallet.lastIndexOf("useLayoutEffect(() => {", resetIdx);
    const passiveStart = liveWallet.lastIndexOf("useEffect(() => {", resetIdx);
    expect(effectStart).toBeGreaterThan(passiveStart);
    const seedIdx = liveWallet.indexOf("seedMultichainFromPersisted(lastMultiChainSnapshot");
    expect(seedIdx).toBeGreaterThan(resetIdx);
  });

  it("stops automatic navigation and tab-return balance refetches once a snapshot exists", () => {
    const liveWallet = readFileSync(join(SRC, "lib/use-live-wallet.ts"), "utf8");
    const stocks = readFileSync(join(SRC, "lib/use-tokenized-stocks.ts"), "utf8");
    const vaultCtx = readFileSync(join(SRC, "features/vaults/vault-context.tsx"), "utf8");

    expect(liveWallet).toContain('useApi("/api/wallet", walletResponse, {\n    ttlMs: Infinity,');
    expect(liveWallet).toContain("if (lastGoodSnapshotAt > 0 && lastGoodSnapshotEpoch === visibleReloadEpoch) return;");
    expect(liveWallet).toContain("lastMultiChainUserId === walletUserId");
    expect(stocks).toContain("const STOCKS_SHARED_TTL_MS = Infinity;");
    expect(vaultCtx).toContain("lastVaultHomeRequestKeyRef");
    expect(vaultCtx).toContain("if (lastVaultHomeRequestKeyRef.current === requestKey) return;");
  });
});

describe("cross-mode multichain bleed prevention", () => {
  beforeEach(() => {
    clearWalletBalanceCacheForTests();
    resetWalletLkgTableReadyForTests();
  });

  it("strips testnet chains when writing or reading mainnet LKG snapshots", async () => {
    const { database } = mockDatabase();
    setWalletBalanceSnapshot("u-bleed", "mainnet", {
      balance: "7.9",
      multichain: { base: { usdc: 7.9, gas: 0.0001 }, arc: { usdc: 100, gas: 0 } },
      balanceReadAt: 1000,
    });
    const memRead = await readWalletLkgSnapshot(database, "u-bleed", "mainnet", "0xabc");
    expect(memRead?.multichain).toEqual({ base: { usdc: 7.9, gas: 0.0001 } });

    await writeWalletLkgSnapshot(database, {
      userId: "u-bleed",
      mode: "mainnet",
      walletAddress: "0xabc",
      balance: "7.9",
      multichain: { base: { usdc: 7.9, gas: 0.0001 }, arc: { usdc: 100, gas: 0 }, arbitrum: { usdc: 50, gas: 0 } },
    });
    expect(getWalletBalanceSnapshot("u-bleed", "mainnet")?.multichain).toEqual({
      base: { usdc: 7.9, gas: 0.0001 },
    });

    clearWalletBalanceCacheForTests();
    const dbWithPoison = {
      execute: vi.fn(async (stmt: unknown) => {
        const text = String(stmt);
        if (text.includes("CREATE TABLE")) return { rows: [] };
        return {
          rows: [
            {
              wallet_address: "0xabc",
              balance: "7.9",
              multichain_json: { base: { usdc: 7.9, gas: 0.0001 }, arc: { usdc: 100, gas: 0 } },
              synced_at_ms: 1733000000000,
            },
          ],
        };
      }),
    } as unknown as Database;
    resetWalletLkgTableReadyForTests();
    const pgRead = await readWalletLkgSnapshot(dbWithPoison, "u-bleed", "mainnet", "0xabc");
    expect(pgRead?.multichain).toEqual({ base: { usdc: 7.9, gas: 0.0001 } });
  });

  it("pins mode tracking on multichain memory, broadcasts, remote sync, and SSE initialUnread", () => {
    const liveWallet = readFileSync(join(SRC, "lib/use-live-wallet.ts"), "utf8");
    const stream = readFileSync(join(SRC, "app/api/wallet/stream/route.ts"), "utf8");
    expect(liveWallet).toContain("let lastMultiChainMode: NetworkMode | null = null;");
    expect(liveWallet).toContain('{ kind: "multichain"; networkMode: NetworkMode; balances: MultiChainBalances }');
    expect(liveWallet).toContain("if (!isWalletPayloadForMode(remote.data, initialMode)) return;");
    expect(liveWallet).toContain("const modeChanged = previousNetworkModeRef.current !== networkMode;");
    expect(liveWallet).toContain("opts?.auto !== true");
    expect(stream).toContain("unreadCount: initialUnread, networkMode: mode");
  });

  it("renders #mobile-bottom-fade before TabBar in Side Panel and guards compact orb hero by mode allowlist", () => {
    const panelApp = readFileSync(join(SRC, "app/panel/panel-app.tsx"), "utf8");
    const sideBranch = panelApp.slice(panelApp.indexOf("// Chrome's side panel"));
    const fadeIdx = sideBranch.indexOf('id="mobile-bottom-fade"');
    const tabBarIdx = sideBranch.indexOf("<TabBar />");
    expect(fadeIdx).toBeGreaterThan(-1);
    expect(tabBarIdx).toBeGreaterThan(fadeIdx);

    const compact = readFileSync(join(SRC, "app/panel/panel-compact.tsx"), "utf8");
    expect(compact).toContain("allowedMultichainIdsForMode(networkMode)");
    expect(compact).toContain("!allowedChains.has(chainId)");
  });
});
