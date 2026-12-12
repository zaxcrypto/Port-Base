import { beforeEach, describe, expect, it, vi } from "vitest";

const requireUserMock = vi.fn();
const limitRequestMock = vi.fn();
const visiblePaymentMock = vi.fn();
const submitAndSettleRefundMock = vi.fn();
const emitWalletBalanceEventMock = vi.fn();
const dbMock = vi.fn(() => ({ fake: "db" }));

vi.mock("next/server", () => ({
  connection: vi.fn(async () => {}),
}));

vi.mock("@/db/client", () => ({
  db: () => dbMock(),
  ensureDbWarm: async () => true,
}));

vi.mock("@/lib/session", () => ({
  requireUser: () => requireUserMock(),
}));

vi.mock("@/lib/app-lock", () => ({
  requireAppLockReadAccess: vi.fn(async () => null),
}));

vi.mock("@/lib/rate-limit", () => ({
  limitRequest: (...args: unknown[]) => limitRequestMock(...args),
}));

vi.mock("@/lib/payments", () => ({
  visiblePayment: (...args: unknown[]) => visiblePaymentMock(...args),
  toPaymentResponse: (row: unknown) => row,
}));

vi.mock("@/lib/send-deps", () => ({
  paymentView: (id: string) => ({ viewerId: id, site: "https://fazer.test", claimSecret: "s" }),
}));

vi.mock("@/lib/claim-bridge", () => ({
  submitAndSettleRefund: (...args: unknown[]) => submitAndSettleRefundMock(...args),
}));

vi.mock("@/lib/wallet-events", () => ({
  emitWalletBalanceEvent: (...args: unknown[]) => emitWalletBalanceEventMock(...args),
}));

import { POST } from "./route";

const USER = { id: "user-1" };
const post = (body: unknown) =>
  POST(new Request("https://fazer.test/api/refunds/claim", { method: "POST", body: JSON.stringify(body) }) as never);

function heldEscrow(over: Record<string, unknown> = {}) {
  return {
    id: "pay_1",
    senderUserId: "user-1",
    route: "escrow",
    status: "held",
    expiresAt: new Date(Date.now() - 10 * 60_000),
    ...over,
  };
}

describe("/api/refunds/claim route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireUserMock.mockResolvedValue(USER);
    limitRequestMock.mockResolvedValue(null);
    visiblePaymentMock.mockResolvedValue(heldEscrow());
    submitAndSettleRefundMock.mockResolvedValue(undefined);
  });

  it("rejects unauthenticated requests with 401 before any refund work", async () => {
    requireUserMock.mockResolvedValue(new Response("unauthorized", { status: 401 }));
    const res = await post({ paymentId: "pay_1" });
    expect(res.status).toBe(401);
    expect(submitAndSettleRefundMock).not.toHaveBeenCalled();
  });

  it("404s when the payment is not visible to the sender", async () => {
    visiblePaymentMock.mockResolvedValue(null);
    const res = await post({ paymentId: "pay_1" });
    expect(res.status).toBe(404);
    expect(submitAndSettleRefundMock).not.toHaveBeenCalled();
  });

  it("404s when the payment belongs to a different sender", async () => {
    visiblePaymentMock.mockResolvedValue(heldEscrow({ senderUserId: "user-2" }));
    const res = await post({ paymentId: "pay_1" });
    expect(res.status).toBe(404);
    expect(submitAndSettleRefundMock).not.toHaveBeenCalled();
  });

  it("rejects non-escrow rows", async () => {
    visiblePaymentMock.mockResolvedValue(heldEscrow({ route: "direct" }));
    const res = await post({ paymentId: "pay_1" });
    expect(res.status).toBe(400);
    expect(submitAndSettleRefundMock).not.toHaveBeenCalled();
  });

  it("is idempotent: an already-refunded row returns 200 with zero relayer work", async () => {
    visiblePaymentMock.mockResolvedValue(heldEscrow({ status: "refunded" }));
    const res = await post({ paymentId: "pay_1" });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.payment.status).toBe("refunded");
    expect(submitAndSettleRefundMock).not.toHaveBeenCalled();
  });

  it("409s on statuses that can never refund (claimed/pending)", async () => {
    visiblePaymentMock.mockResolvedValue(heldEscrow({ status: "claimed" }));
    const res = await post({ paymentId: "pay_1" });
    expect(res.status).toBe(409);
    expect(submitAndSettleRefundMock).not.toHaveBeenCalled();
  });

  it("409s while the claim window is still open (<60s past expiry)", async () => {
    visiblePaymentMock.mockResolvedValue(heldEscrow({ expiresAt: new Date(Date.now() - 30_000) }));
    const res = await post({ paymentId: "pay_1" });
    expect(res.status).toBe(409);
    expect(submitAndSettleRefundMock).not.toHaveBeenCalled();
  });

  it("submits the refund, emits the balance event and returns the updated row", async () => {
    visiblePaymentMock
      .mockResolvedValueOnce(heldEscrow())
      .mockResolvedValueOnce(heldEscrow({ status: "refunded", refundTxHash: "0xtx" }));
    const res = await post({ paymentId: "pay_1" });
    expect(res.status).toBe(200);
    expect(submitAndSettleRefundMock).toHaveBeenCalledWith(dbMock(), "pay_1");
    expect(emitWalletBalanceEventMock).toHaveBeenCalledWith("user-1");
    const body = await res.json();
    expect(body.payment.status).toBe("refunded");
  });
});
