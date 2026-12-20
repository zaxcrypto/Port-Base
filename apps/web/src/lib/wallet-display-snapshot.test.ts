import { beforeEach, describe, expect, it, vi } from "vitest";

function installFakeWindow() {
  const store = new Map<string, string>();
  const listeners = new Map<string, Set<(e: unknown) => void>>();
  const localStorage = {
    get length() { return store.size; },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  };
  const win = {
    localStorage,
    addEventListener: (name: string, fn: (e: unknown) => void) => {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name)!.add(fn);
    },
    removeEventListener: () => {},
    dispatch: (name: string, detail: unknown) => {
      for (const fn of listeners.get(name) ?? []) fn({ detail });
    },
  };
  (globalThis as Record<string, unknown>).window = win;
  return { store, win };
}

const snapshot = { balance: "101.5", multichain: { base: { usdc: 2, gas: 1 } }, walletAddress: "0xabc" };

describe("wallet display snapshot persistence", () => {
  beforeEach(() => {
    installFakeWindow();
    vi.resetModules();
  });

  it("round-trips the last-known balance per user and network mode", async () => {
    const mod = await import("./wallet-display-snapshot");
    mod.writeWalletDisplaySnapshot("user-a", "testnet", snapshot);
    const hit = mod.readWalletDisplaySnapshot("user-a", "testnet");
    expect(hit?.balance).toBe("101.5");
    expect(hit?.userId).toBe("user-a");
    expect(hit?.multichain.base).toEqual({ usdc: 2, gas: 1 });
    expect(mod.readWalletDisplaySnapshot("user-a", "mainnet")).toBeNull();
  });

  it("never returns one account's snapshot to another account or signed-out state", async () => {
    const mod = await import("./wallet-display-snapshot");
    mod.writeWalletDisplaySnapshot("user-a", "testnet", snapshot);
    expect(mod.readWalletDisplaySnapshot("user-b", "testnet")).toBeNull();
    expect(mod.readWalletDisplaySnapshot(null, "testnet")).toBeNull();
  });

  it("does not write snapshots without a user or wallet address", async () => {
    const mod = await import("./wallet-display-snapshot");
    mod.writeWalletDisplaySnapshot(null, "testnet", snapshot);
    mod.writeWalletDisplaySnapshot("user-a", "testnet", { ...snapshot, walletAddress: "" });
    expect(window.localStorage.length).toBe(0);
  });

  it("purges malformed or mismatched stored payloads instead of rendering them", async () => {
    const mod = await import("./wallet-display-snapshot");
    const key = "fazer:u:user-a:wallet-display:testnet";
    window.localStorage.setItem(key, JSON.stringify({ ...snapshot, userId: "user-b", savedAt: 1 }));
    expect(mod.readWalletDisplaySnapshot("user-a", "testnet")).toBeNull();
    expect(window.localStorage.getItem(key)).toBeNull();

    window.localStorage.setItem(key, JSON.stringify({ balance: 42 }));
    expect(mod.readWalletDisplaySnapshot("user-a", "testnet")).toBeNull();
    expect(window.localStorage.getItem(key)).toBeNull();

    window.localStorage.setItem(key, "not-json{");
    expect(mod.readWalletDisplaySnapshot("user-a", "testnet")).toBeNull();
    expect(window.localStorage.getItem(key)).toBeNull();
  });

  it("clears legacy unscoped keys and every user-scoped mode on demand", async () => {
    const mod = await import("./wallet-display-snapshot");
    for (const mode of ["testnet", "mainnet"] as const) {
      mod.writeWalletDisplaySnapshot("user-a", mode, { ...snapshot, balance: "1" });
      mod.writeWalletDisplaySnapshot("user-b", mode, { ...snapshot, balance: "2" });
      window.localStorage.setItem(`fazer:wallet-display:${mode}`, "legacy");
    }
    mod.clearWalletDisplaySnapshots();
    expect(window.localStorage.length).toBe(0);
  });

  it("wipes persisted balances the moment App Lock engages", async () => {
    const mod = await import("./wallet-display-snapshot");
    mod.writeWalletDisplaySnapshot("user-a", "testnet", snapshot);
    mod.attachWalletSnapshotLockGuard();
    const detail = JSON.stringify({ locked: true, lastActiveAt: Date.now(), updatedAt: Date.now() });
    (window as unknown as { dispatch: (n: string, d: unknown) => void }).dispatch("fazer:app-lock-state", detail);
    expect(mod.readWalletDisplaySnapshot("user-a", "testnet")).toBeNull();
  });

  it("keeps the snapshot on unlock events (only locking wipes)", async () => {
    const mod = await import("./wallet-display-snapshot");
    mod.writeWalletDisplaySnapshot("user-a", "testnet", snapshot);
    mod.attachWalletSnapshotLockGuard();
    const detail = JSON.stringify({ locked: false, lastActiveAt: Date.now(), updatedAt: Date.now() });
    (window as unknown as { dispatch: (n: string, d: unknown) => void }).dispatch("fazer:app-lock-state", detail);
    expect(mod.readWalletDisplaySnapshot("user-a", "testnet")?.balance).toBe("101.5");
  });

  it("strips non-base chains on mainnet writes and auto-heals poisoned mainnet storage on read", async () => {
    const mod = await import("./wallet-display-snapshot");
    const key = "fazer:u:user-a:wallet-display:mainnet";
    window.localStorage.setItem(
      key,
      JSON.stringify({
        userId: "user-a",
        balance: "7.9",
        walletAddress: "0xabc",
        savedAt: Date.now(),
        multichain: {
          base: { usdc: 7.9, gas: 0.0001 },
          arc: { usdc: 100, gas: 0 },
          arbitrum: { usdc: 50, gas: 0 },
        },
      }),
    );

    const healed = mod.readWalletDisplaySnapshot("user-a", "mainnet");
    expect(healed?.multichain).toEqual({ base: { usdc: 7.9, gas: 0.0001 } });
    const persistedAfterRead = JSON.parse(window.localStorage.getItem(key)!) as { multichain: Record<string, unknown> };
    expect(persistedAfterRead.multichain).toEqual({ base: { usdc: 7.9, gas: 0.0001 } });

    mod.writeWalletDisplaySnapshot("user-a", "mainnet", {
      balance: "7.9",
      walletAddress: "0xabc",
      multichain: {
        base: { usdc: 7.9, gas: 0.0001 },
        arc: { usdc: 100, gas: 0 },
      },
    });
    const written = JSON.parse(window.localStorage.getItem(key)!) as { multichain: Record<string, unknown> };
    expect(written.multichain).toEqual({ base: { usdc: 7.9, gas: 0.0001 } });
  });
});
