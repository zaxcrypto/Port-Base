import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/db/client";

const { notifySafeMock } = vi.hoisted(() => ({
  notifySafeMock: vi.fn(async () => ({ created: true, id: "n1" })),
}));

vi.mock("@/lib/notifications", () => ({
  notifySafe: notifySafeMock,
}));

vi.mock("@/lib/cdp", () => ({
  getBaseMainnetClient: () => ({
    readContract: vi.fn(async () => {
      throw new Error("default mock should not hit RPC");
    }),
  }),
}));

import { syncBaseUsdcWatermarkSilent, syncIncomingBaseDeposit } from "./incoming-deposit";

function createFakeDb(initialLastSyncedUsdc: string | null) {
  let lastSyncedUsdc = initialLastSyncedUsdc;
  const fakeDb = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [{ lastSyncedUsdc }],
        }),
      }),
    }),
    update: () => ({
      set: (values: { lastSyncedUsdc?: string | null }) => ({
        where: async () => {
          if ("lastSyncedUsdc" in values) {
            lastSyncedUsdc = values.lastSyncedUsdc ?? null;
          }
        },
      }),
    }),
  };
  return {
    db: fakeDb as unknown as Database,
    getLastSyncedUsdc: () => lastSyncedUsdc,
  };
}

const WALLET = "0x2222222222222222222222222222222222222222";

describe("syncBaseUsdcWatermarkSilent and syncIncomingBaseDeposit", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("silences bogus Deposit Received delta after a $3 borrow even with a stale prior watermark", async () => {
    // Reproduces the exact reported bug: stale lastSyncedUsdc was 4.2706, balance jumped to 6.60 after $3 borrow.
    const { db, getLastSyncedUsdc } = createFakeDb("4.2706");

    await syncBaseUsdcWatermarkSilent(db, {
      userId: "u1",
      walletAddress: WALLET,
      expectedDeltaUnits: 3_000_000n,
      readLiveUsdcBalance: async () => 6_600_000n,
    });

    expect(getLastSyncedUsdc()).toBe("6.6");
    expect(notifySafeMock).not.toHaveBeenCalled();

    await syncIncomingBaseDeposit(db, {
      userId: "u1",
      walletAddress: WALLET,
      liveUsdc: "6.60",
    });

    expect(notifySafeMock).not.toHaveBeenCalled();
  });

  it("handles 1-block RPC lag after an internal inflow by advancing by expectedDeltaUnits", async () => {
    const { db, getLastSyncedUsdc } = createFakeDb("3.60");

    await syncBaseUsdcWatermarkSilent(db, {
      userId: "u1",
      walletAddress: WALLET,
      expectedDeltaUnits: 3_000_000n,
      // RPC still reports the exact pre-tx balance
      readLiveUsdcBalance: async () => 3_600_000n,
    });

    expect(getLastSyncedUsdc()).toBe("6.6");

    await syncIncomingBaseDeposit(db, {
      userId: "u1",
      walletAddress: WALLET,
      liveUsdc: "6.60",
    });

    expect(notifySafeMock).not.toHaveBeenCalled();
  });

  it("falls back to prevUnits + expectedDeltaUnits when on-chain balance read fails", async () => {
    const { db, getLastSyncedUsdc } = createFakeDb("3.60");

    await syncBaseUsdcWatermarkSilent(db, {
      userId: "u1",
      walletAddress: WALLET,
      expectedDeltaUnits: 3_000_000n,
      readLiveUsdcBalance: async () => {
        throw new Error("RPC timeout");
      },
    });

    expect(getLastSyncedUsdc()).toBe("6.6");
    expect(notifySafeMock).not.toHaveBeenCalled();
  });

  it("lowers watermark on internal outflow so a genuinely new $5 external deposit still notifies with chain Base", async () => {
    const { db, getLastSyncedUsdc } = createFakeDb("10.00");

    await syncBaseUsdcWatermarkSilent(db, {
      userId: "u1",
      walletAddress: WALLET,
      expectedDeltaUnits: -6_400_000n,
      readLiveUsdcBalance: async () => 3_600_000n,
    });

    expect(getLastSyncedUsdc()).toBe("3.6");
    expect(notifySafeMock).not.toHaveBeenCalled();

    await syncIncomingBaseDeposit(db, {
      userId: "u1",
      walletAddress: WALLET,
      liveUsdc: "8.60",
    });

    expect(notifySafeMock).toHaveBeenCalledTimes(1);
    expect(notifySafeMock).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        userId: "u1",
        networkMode: "mainnet",
        title: "Deposit Received",
        body: "+5 USDC received on Base",
        metadata: expect.objectContaining({
          amountUsdc: "5",
          assetSymbol: "USDC",
          chain: "Base",
          status: "Completed",
        }),
      }),
    );
  });
});
