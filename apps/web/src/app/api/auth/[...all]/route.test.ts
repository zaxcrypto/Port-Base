import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  limitRequest: vi.fn(),
  authPost: vi.fn(),
  authGet: vi.fn(),
}));

vi.mock("@/db/client", () => ({
  ensureDbWarm: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/api/mocks", () => ({
  MOCK: { passkeys: [] },
  mockMode: () => false,
  resetDynamicMockWallet: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({
  auth: () => ({}),
}));
vi.mock("better-auth/next-js", () => ({
  toNextJsHandler: () => ({
    GET: mocks.authGet,
    POST: mocks.authPost,
  }),
}));
vi.mock("@/lib/rate-limit", () => ({
  clientIp: () => "127.0.0.1",
  limitRequest: (...args: unknown[]) => mocks.limitRequest(...args),
}));

import { POST } from "./route";

describe("auth/[...all] per-mailbox OTP rate limits", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authPost.mockResolvedValue(Response.json({ ok: true }));
  });

  it("blocks /email-otp/send-verification-otp before Better Auth when mailbox send cap is hit", async () => {
    mocks.limitRequest
      .mockResolvedValueOnce(null) // IP limit passes
      .mockResolvedValueOnce(new Response("Too many requests", { status: 429 })); // mailbox send limit hits

    const req = new Request("https://fazer.pro/api/auth/email-otp/send-verification-otp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "User@Example.com", type: "sign-in" }),
    });
    const res = await POST(req);
    expect(res.status).toBe(429);
    expect(mocks.authPost).not.toHaveBeenCalled();
    expect(mocks.limitRequest).toHaveBeenNthCalledWith(
      2,
      expect.stringMatching(/^auth:otp-send:[0-9a-f]{32}$/),
      5,
      10 * 60 * 1000,
    );
  });

  it("blocks /sign-in/email-otp before Better Auth when mailbox verify cap is hit across resends", async () => {
    mocks.limitRequest
      .mockResolvedValueOnce(null) // IP limit passes
      .mockResolvedValueOnce(new Response("Too many requests", { status: 429 })); // mailbox verify limit hits

    const req = new Request("https://fazer.pro/api/auth/sign-in/email-otp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "user@example.com", otp: "123456" }),
    });
    const res = await POST(req);
    expect(res.status).toBe(429);
    expect(mocks.authPost).not.toHaveBeenCalled();
    expect(mocks.limitRequest).toHaveBeenNthCalledWith(
      2,
      expect.stringMatching(/^auth:otp-verify:[0-9a-f]{32}$/),
      10,
      15 * 60 * 1000,
    );
  });

  it("passes non-OTP auth routes straight through without extra mailbox limit calls", async () => {
    mocks.limitRequest.mockResolvedValueOnce(null);

    const req = new Request("https://fazer.pro/api/auth/sign-out", {
      method: "POST",
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(mocks.limitRequest).toHaveBeenCalledTimes(1);
    expect(mocks.authPost).toHaveBeenCalledTimes(1);
  });
});
