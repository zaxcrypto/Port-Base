import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const notifySafeMock = vi.fn();
const emitWalletBalanceEventMock = vi.fn();
const circleTransactionDetailsMock = vi.fn();
const resolveUserIdForCircleWalletMock = vi.fn();
const syncPaymentMock = vi.fn();

const insertMock = vi.fn(() => ({ values: () => ({ onConflictDoNothing: () => ({ returning: async () => [{ notificationId: "n1" }] }) }) }));
const updateMock = vi.fn(() => ({ set: () => ({ where: () => ({ returning: async () => [] }) }) }));
const selectMock = vi.fn(() => ({
  from: () => ({
    where: () => {
      const result: unknown[] = [];
      return Object.assign(Promise.resolve(result), {
        limit: async () => result,
      });
    },
  }),
}));

vi.mock("@/db/client", () => ({
  db: () => ({ select: selectMock, insert: insertMock, update: updateMock }),
  ensureDbWarm: async () => true,
}));

vi.mock("@/lib/circle-webhooks", () => ({
  circlePublicKeyFetcher: () => vi.fn(),
  createWebhookVerifier: () => async () => true,
}));

vi.mock("@/lib/circle", () => ({
  circleTransactionDetails: (...args: unknown[]) => circleTransactionDetailsMock(...args),
  resolveUserIdForCircleWallet: (...args: unknown[]) => resolveUserIdForCircleWalletMock(...args),
}));

vi.mock("@/lib/notifications", () => ({
  notifySafe: (...args: unknown[]) => notifySafeMock(...args),
}));

vi.mock("@/lib/wallet-events", () => ({
  emitWalletBalanceEvent: (...args: unknown[]) => emitWalletBalanceEventMock(...args),
}));

vi.mock("@/lib/services", () => ({
  trackingDeps: () => ({}),
}));

vi.mock("@/lib/tracking", () => ({
  CIRCLE_DONE: new Set(["COMPLETE", "CONFIRMED", "CLEARED"]),
  syncPayment: (...args: unknown[]) => syncPaymentMock(...args),
}));

import { POST } from "./route";

describe("/api/webhooks/circle POST", () => {
  const originalKey = process.env.CIRCLE_LIVE_API_KEY;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CIRCLE_LIVE_API_KEY = "LIVE_API_KEY:test-circle-api-key";
    process.env.CIRCLE_LIVE_ENTITY_SECRET = "a".repeat(64);
    process.env.CIRCLE_LIVE_WALLET_SET_ID = "wallet-set-test";
  });

  afterEach(() => {
    if (originalKey === undefined) delete process.env.CIRCLE_LIVE_API_KEY;
    else process.env.CIRCLE_LIVE_API_KEY = originalKey;
    delete process.env.CIRCLE_LIVE_ENTITY_SECRET;
    delete process.env.CIRCLE_LIVE_WALLET_SET_ID;
  });

  it("awaits notifySafe Web Push completion before returning 200 OK on an inbound USDC deposit", async () => {
    let resolveNotify!: () => void;
    let notifySettled = false;
    notifySafeMock.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveNotify = () => {
            notifySettled = true;
            resolve();
          };
        }),
    );

    circleTransactionDetailsMock.mockResolvedValue({
      state: "COMPLETE",
      txHash: "0xabc123",
      blockchain: "ARC",
      amounts: ["10"],
      transactionType: "INBOUND",
    });

    const req = new Request("https://fazer.pro/api/webhooks/circle", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-circle-signature": "sig",
        "x-circle-key-id": "key-1",
      },
      body: JSON.stringify({
        notificationId: "n1",
        notificationType: "transactions.inbound",
        notification: {
          id: "circle-tx-10",
          walletId: "wallet-1",
          refId: "user-123",
        },
      }),
    });

    let responseResolved = false;
    const responsePromise = POST(req).then((res) => {
      responseResolved = true;
      return res;
    });

    // Wait microtasks until notifySafe is invoked inside handlePost.
    await vi.waitFor(() => {
      expect(notifySafeMock).toHaveBeenCalledTimes(1);
    });

    // Critical serverless check: webhook MUST NOT return 200 OK before notifySafe/Web Push settles.
    expect(notifySettled).toBe(false);
    expect(responseResolved).toBe(false);

    expect(notifySafeMock).toHaveBeenCalledWith(expect.anything(), {
      userId: "user-123",
      type: "payment",
      title: "USDC Received",
      body: "Received 10.00 USDC on Arc.",
      networkMode: "mainnet",
      dedupeKey: "circle-deposit:circle-tx-10",
    });

    resolveNotify();
    const res = await responsePromise;
    expect(res.status).toBe(200);
    expect(emitWalletBalanceEventMock).toHaveBeenCalledWith("user-123");
  });
});
