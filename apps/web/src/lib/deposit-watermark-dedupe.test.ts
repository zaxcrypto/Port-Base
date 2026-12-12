import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  claimDepositToastEmission,
  clearDepositWatermarks,
  recordObservedBalanceWatermark,
} from "@/lib/live-notification-ledger";

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key: string) => data.get(key) ?? null,
    key: (index: number) => Array.from(data.keys())[index] ?? null,
    removeItem: (key: string) => {
      data.delete(key);
    },
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  };
}

describe("Persistent deposit watermark and stale balance replay prevention", () => {
  it("emits +90 USDC once on 10 -> 100 and never replays after close & reopen", () => {
    const store = memoryStorage();
    recordObservedBalanceWatermark({ userId: "u1", mode: "testnet", chainId: "arc", balance: 10, store });

    // Real deposit arrives: 10 -> 100 USDC
    const first = claimDepositToastEmission({
      userId: "u1",
      mode: "testnet",
      chainId: "arc",
      prevBalance: 10,
      nextBalance: 100,
      store,
    });
    expect(first).toEqual({ emit: true, diff: "90.00" });

    // User closes & reopens; even if stale 10 USDC hydrates first and then 100 USDC arrives, NEVER replay.
    const replay = claimDepositToastEmission({
      userId: "u1",
      mode: "testnet",
      chainId: "arc",
      prevBalance: 10,
      nextBalance: 100,
      store,
    });
    expect(replay.emit).toBe(false);
  });

  it("never replays +2242.56 USDC on Base Sepolia after a transient 0 RPC blip", () => {
    const store = memoryStorage();
    recordObservedBalanceWatermark({ userId: "u1", mode: "testnet", chainId: "base", balance: 2242.56, store });

    // Transient RPC failure reports 0: must NOT wipe the 2242.56 watermark
    recordObservedBalanceWatermark({ userId: "u1", mode: "testnet", chainId: "base", balance: 0, store });

    // Next poll recovers to 2242.56 from 0: must NOT emit a false +2242.56 deposit toast
    const falseBlip = claimDepositToastEmission({
      userId: "u1",
      mode: "testnet",
      chainId: "base",
      prevBalance: 0,
      nextBalance: 2242.56,
      store,
    });
    expect(falseBlip.emit).toBe(false);
  });

  it("still alerts on genuinely new deposits after a real non-zero spend", () => {
    const store = memoryStorage();
    recordObservedBalanceWatermark({ userId: "u1", mode: "testnet", chainId: "arc", balance: 100, store });

    // User sends 40 USDC (confirmed balance drops to 60)
    recordObservedBalanceWatermark({ userId: "u1", mode: "testnet", chainId: "arc", balance: 60, store });

    // New deposit of 25 USDC arrives (60 -> 85)
    const next = claimDepositToastEmission({
      userId: "u1",
      mode: "testnet",
      chainId: "arc",
      prevBalance: 60,
      nextBalance: 85,
      store,
    });
    expect(next).toEqual({ emit: true, diff: "25.00" });
  });

  it("scopes watermarks per user and network mode and clears cleanly on sign-out", () => {
    const store = memoryStorage();
    claimDepositToastEmission({ userId: "u1", mode: "testnet", chainId: "arc", prevBalance: 0, nextBalance: 50, store });

    const otherUser = claimDepositToastEmission({
      userId: "u2",
      mode: "testnet",
      chainId: "arc",
      prevBalance: 0,
      nextBalance: 50,
      store,
    });
    expect(otherUser.emit).toBe(true);

    clearDepositWatermarks(store);
    const afterSignOut = claimDepositToastEmission({
      userId: "u1",
      mode: "testnet",
      chainId: "arc",
      prevBalance: 0,
      nextBalance: 50,
      store,
    });
    expect(afterSignOut.emit).toBe(true);
  });

  it("persists live SSE balance updates immediately and gates deposit toasts in use-live-wallet.ts", () => {
    const src = readFileSync(resolve(__dirname, "use-live-wallet.ts"), "utf8");
    const onBalanceIdx = src.indexOf("onBalance: (data) => {");
    const onMultiChainIdx = src.indexOf("onMultiChain: (balances) => {");
    expect(onBalanceIdx).toBeGreaterThan(-1);
    expect(onMultiChainIdx).toBeGreaterThan(onBalanceIdx);

    const onBalanceBody = src.slice(onBalanceIdx, onMultiChainIdx);
    expect(onBalanceBody).toContain("claimDepositToastEmission(");
    expect(onBalanceBody).toContain("lastLiveArcBalance = data.wallet.balance;");
    expect(onBalanceBody).toContain("persistDisplaySnapshot(walletUserId, activeMode);");
    expect(onBalanceBody).toContain("notifyExtensionBalanceUpdated(activeMode");
    expect(src).toContain("clearDepositWatermarks();");
  });
});
