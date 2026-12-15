import { beforeEach, describe, expect, it, vi } from "vitest";

const nudgeUnsubmittedMock = vi.hoisted(() => vi.fn<(db: unknown, paymentId: string) => Promise<void>>(async () => {}));
const nudgePendingDepositsMock = vi.hoisted(() => vi.fn<(db: unknown, filter: unknown) => Promise<void>>(async () => {}));
const nudgeClaimSettlementMock = vi.hoisted(() => vi.fn(async () => {}));
const visiblePaymentMock = vi.hoisted(() => vi.fn());

vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/db/client", () => ({ db: () => ({}), ensureDbWarm: async () => true }));
vi.mock("@/lib/api/mocks", () => ({ mockMode: () => false, mockPayment: vi.fn() }));
vi.mock("@/lib/claim-bridge", () => ({
  nudgeClaimSettlement: nudgeClaimSettlementMock,
  nudgePendingDeposits: nudgePendingDepositsMock,
  nudgeUnsubmittedPayment: nudgeUnsubmittedMock,
  submitAndSettleRefund: vi.fn(),
}));
vi.mock("@/lib/network-mode", () => ({ networkModeFromRequest: () => "testnet" }));
vi.mock("@/lib/payments", () => ({
  toPaymentResponse: (row: { id: string; status: string }) => ({ id: row.id, status: row.status, route: "escrow" }),
  visiblePayment: visiblePaymentMock,
}));
vi.mock("@/lib/send-deps", () => ({ paymentView: () => ({}) }));
vi.mock("@/lib/app-lock", () => ({ requireAppLockReadAccess: async () => null }));
vi.mock("@/lib/session", () => ({ requireUser: async () => ({ id: "user-1" }) }));
vi.mock("@/lib/rate-limit", () => ({ limitRequest: async () => null }));

import { GET } from "./route";

const params = { params: Promise.resolve({ id: "pay-1" }) } as never;
const request = new Request("https://fazer.test/api/payments/pay-1") as never;

function pendingRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "pay-1",
    status: "pending",
    circleTxId: null,
    senderUserId: "user-1",
    route: "escrow",
    expiresAt: null,
    claimCircleTxId: null,
    refundCircleTxId: null,
    ...overrides,
  };
}

describe("GET /api/payments/[id] active reconciliation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("nudges an unsubmitted pending payment and answers with the reconciled row", async () => {
    const stuck = pendingRow();
    const healed = pendingRow({ circleTxId: "circle-abc" });
    visiblePaymentMock.mockResolvedValueOnce(stuck).mockResolvedValueOnce(healed);

    const res = await GET(request, params);
    expect(res.status).toBe(200);
    expect(nudgeUnsubmittedMock).toHaveBeenCalledTimes(1);
    expect(nudgeUnsubmittedMock.mock.calls[0]?.[1]).toBe("pay-1");
    expect(nudgePendingDepositsMock).not.toHaveBeenCalled();
    // The response is the row re-read after reconciliation, never the pre-nudge snapshot.
    const body = (await res.json()) as { payment: { circleTxId?: string } & Record<string, unknown> };
    expect(body.payment).toMatchObject({ id: "pay-1", status: "pending" });
    expect(visiblePaymentMock).toHaveBeenCalledTimes(2);
  });

  it("nudges the deposit sync instead when the payment already reached Circle", async () => {
    const submitted = pendingRow({ circleTxId: "circle-xyz" });
    visiblePaymentMock.mockResolvedValueOnce(submitted).mockResolvedValueOnce(submitted);

    const res = await GET(request, params);
    expect(res.status).toBe(200);
    expect(nudgePendingDepositsMock).toHaveBeenCalledTimes(1);
    expect(nudgePendingDepositsMock.mock.calls[0]?.[1]).toEqual({ paymentId: "pay-1" });
    expect(nudgeUnsubmittedMock).not.toHaveBeenCalled();
  });

  it("never reconciles a payment that already settled", async () => {
    visiblePaymentMock.mockResolvedValueOnce(pendingRow({ status: "held", expiresAt: new Date(Date.now() + 86_400_000) }));

    const res = await GET(request, params);
    expect(res.status).toBe(200);
    expect(nudgeUnsubmittedMock).not.toHaveBeenCalled();
    expect(nudgePendingDepositsMock).not.toHaveBeenCalled();
  });
});
