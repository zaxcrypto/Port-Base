import { beforeEach, describe, expect, it, vi } from "vitest";

const submitAndSettleRefundMock = vi.fn();
const scheduleRefundJobMock = vi.fn().mockResolvedValue(true);

const rowsQueue: { status: string; refundCircleTxId: string | null; expiresAt?: Date; route?: string }[][] = [];
const dbMock = vi.fn(() => ({
  select: () => ({
    from: () => ({
      where: () => ({
        limit: () => Promise.resolve(rowsQueue.shift() ?? []),
      }),
    }),
  }),
}));

vi.mock("next/server", () => ({
  connection: vi.fn(async () => {}),
}));

vi.mock("@/db/client", () => ({
  db: () => dbMock(),
  ensureDbWarm: async () => true,
}));

vi.mock("@/lib/auth", () => ({
  authEnv: () => ({ BETTER_AUTH_URL: "https://fazer.test" }),
}));

vi.mock("@/lib/claim-bridge", () => ({
  REFUND_JOB_CONFIRM_WAIT_MS: 30_000,
  submitAndSettleRefund: (...args: unknown[]) => submitAndSettleRefundMock(...args),
}));

vi.mock("@/lib/qstash", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/qstash")>();
  return {
    ...actual,
    qstashReceiver: () => ({}),
    verifyQstashRequest: async () => true,
    scheduleRefundJob: (args: { site: string; paymentId: string; hop: number; delaySeconds: number }) => scheduleRefundJobMock(args),
  };
});

import { POST } from "./route";

const past = new Date(Date.now() - 10 * 60_000);
const post = (hop: number) =>
  POST(new Request("https://fazer.test/api/jobs/refund-payment", { method: "POST", body: JSON.stringify({ paymentId: "pay_1", hop }) }) as never);

describe("refund-payment job", () => {
  beforeEach(() => {
    rowsQueue.length = 0;
    submitAndSettleRefundMock.mockReset();
    scheduleRefundJobMock.mockClear();
  });

  it("settles with the capped confirmation wait the job runtime can afford", async () => {
    rowsQueue.push(
      [{ status: "held", refundCircleTxId: null, expiresAt: past, route: "escrow" }],
      [{ status: "refunded", refundCircleTxId: "tx_1" }],
    );
    const res = await post(0);
    expect(res.status).toBe(200);
    const arg = submitAndSettleRefundMock.mock.calls[0];
    expect(arg[1]).toBe("pay_1");
    expect(arg[2].confirmWaitMs).toBeLessThanOrEqual(30_000);
  });

  it("queues a retry hop when the payment is still held and no refund was submitted", async () => {
    rowsQueue.push(
      [{ status: "held", refundCircleTxId: null, expiresAt: past, route: "escrow" }],
      [{ status: "held", refundCircleTxId: null }],
    );
    const res = await post(2);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, status: "held", retryScheduled: true });
    expect(scheduleRefundJobMock).toHaveBeenCalledWith(expect.objectContaining({ paymentId: "pay_1", hop: 3 }));
  });

  it("does not retry past the hop limit", async () => {
    rowsQueue.push(
      [{ status: "held", refundCircleTxId: null, expiresAt: past, route: "escrow" }],
      [{ status: "held", refundCircleTxId: null }],
    );
    const res = await post(50);
    expect(await res.json()).toMatchObject({ ok: true, retryScheduled: false, syncScheduled: false });
    expect(scheduleRefundJobMock).not.toHaveBeenCalled();
  });

  it("queues a short sync hop while the submitted refund is still confirming", async () => {
    rowsQueue.push(
      [{ status: "held", refundCircleTxId: null, expiresAt: past, route: "escrow" }],
      [{ status: "held", refundCircleTxId: "tx_1" }],
    );
    const res = await post(0);
    expect(await res.json()).toMatchObject({ ok: true, syncScheduled: true, retryScheduled: false });
    expect(scheduleRefundJobMock).toHaveBeenCalledWith(expect.objectContaining({ hop: 1 }));
  });
});
