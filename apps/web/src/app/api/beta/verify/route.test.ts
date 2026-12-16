import { beforeEach, describe, expect, it, vi } from "vitest";

const redeemMock = vi.fn();
const gateRequiredMock = vi.fn();
const requireUserMock = vi.fn();
const rateLimitMock = vi.fn();
let failRows: { count: number }[] = [];

const dbMock = {
  select: () => ({
    from: () => ({
      where: () => ({
        limit: async () => failRows,
      }),
    }),
  }),
};

vi.mock("next/server", () => ({
  connection: vi.fn(async () => {}),
}));

vi.mock("@/db/client", () => ({
  db: () => dbMock,
  ensureDbWarm: vi.fn(async () => {}),
}));

vi.mock("@/lib/api/mocks", () => ({
  mockMode: () => false,
}));

vi.mock("@/lib/beta-access", () => ({
  mainnetBetaGateRequired: () => gateRequiredMock(),
  redeemBetaCode: (...args: unknown[]) => redeemMock(...args),
}));

vi.mock("@/lib/session", () => ({
  requireUserAllowingSetup: () => requireUserMock(),
}));

vi.mock("@/lib/rate-limit", () => ({
  clientIp: () => "203.0.113.7",
  rateLimit: (...args: unknown[]) => rateLimitMock(...args),
}));

import { POST } from "./route";

const req = (code: unknown) =>
  new Request("https://fazer.pro/api/beta/verify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code }),
  });

describe("/api/beta/verify route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    failRows = [];
    requireUserMock.mockResolvedValue({ id: "user-1", email: "user@example.com" });
    gateRequiredMock.mockResolvedValue(true);
    redeemMock.mockResolvedValue({ ok: true });
    rateLimitMock.mockResolvedValue({ ok: true });
  });

  it("returns ok immediately when the gate does not hold the user (admin, granted, public beta)", async () => {
    gateRequiredMock.mockResolvedValue(false);
    const res = await POST(req("anything"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(redeemMock).not.toHaveBeenCalled();
  });

  it("redeems a valid code and answers ok for the unlocking transition", async () => {
    const res = await POST(req("  My-Invite-1 "));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(redeemMock).toHaveBeenCalledWith(dbMock, { id: "user-1", email: "user@example.com" }, "  My-Invite-1 ", expect.any(Date));
    // A successful redemption never consumes the failure budget.
    expect(rateLimitMock).not.toHaveBeenCalled();
  });

  it("rejects an invalid code with 403 BETA_CODE_INVALID and counts the failure per user and per IP", async () => {
    redeemMock.mockResolvedValue({ ok: false, reason: "invalid_code" });
    const res = await POST(req("wrong-code"));
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error.code).toBe("BETA_CODE_INVALID");
    expect(rateLimitMock).toHaveBeenCalledTimes(2);
    const keys = rateLimitMock.mock.calls.map((c) => c[1]);
    expect(keys).toContain("beta-verify-fail:user:user-1");
    expect(keys).toContain("beta-verify-fail:ip:203.0.113.7");
    for (const call of rateLimitMock.mock.calls) {
      expect(call[2]).toMatchObject({ limit: 5, windowMs: 600_000 });
    }
  });

  it("answers 429 once the failure window is full, without validating the code at all", async () => {
    failRows = [{ count: 5 }];
    const res = await POST(req("any-code"));
    expect(res.status).toBe(429);
    const body = await res.json();
    expect(body.error.code).toBe("RATE_LIMITED");
    expect(typeof body.error.retryAfterSeconds).toBe("number");
    expect(redeemMock).not.toHaveBeenCalled();
  });

  it("still validates below the failure limit", async () => {
    failRows = [{ count: 4 }];
    const res = await POST(req("some-code"));
    expect(res.status).toBe(200);
    expect(redeemMock).toHaveBeenCalled();
  });

  it("400s a malformed body and 401s a signed-out caller", async () => {
    const bad = await POST(new Request("https://fazer.pro/api/beta/verify", { method: "POST", body: "not json" }));
    expect(bad.status).toBe(400);

    requireUserMock.mockResolvedValue(new Response(JSON.stringify({ error: { code: "UNAUTHORIZED" } }), { status: 401 }));
    const unauthed = await POST(req("x"));
    expect(unauthed.status).toBe(401);
    expect(redeemMock).not.toHaveBeenCalled();
  });
});
