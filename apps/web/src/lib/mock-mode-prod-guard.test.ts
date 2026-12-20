import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Phase 3 hoisted the mock branch ahead of `requireUser` in five routes (vaults markets, state,
 * action, history and gas preflight) so the mock-mode browser could exercise them. That ordering
 * is only safe because `mockMode()` itself is the production guard: under a production runtime it
 * answers false no matter what the env, cookies or headers say, so the hoisted branches can never
 * serve fixtures - or skip authentication - in production. These tests pin exactly that.
 */

import { mockMode, productionRuntime } from "@/lib/mock-mode";

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) => (name === "fazer_mock_session" ? { value: "ready" } : undefined),
  })),
}));

describe("mockMode production guard", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("answers false under NODE_ENV=production even with FAZER_API_MOCKS=1 or legacy DOTS_API_MOCKS=1 set", () => {
    expect(mockMode({ NODE_ENV: "production", FAZER_API_MOCKS: "1" })).toBe(false);
    expect(mockMode({ NODE_ENV: "production", DOTS_API_MOCKS: "1" })).toBe(false);
  });

  it("answers false under VERCEL_ENV=production even with FAZER_API_MOCKS=1 or legacy DOTS_API_MOCKS=1 set", () => {
    expect(mockMode({ NODE_ENV: "development", VERCEL_ENV: "production", FAZER_API_MOCKS: "1" })).toBe(false);
    expect(mockMode({ NODE_ENV: "development", VERCEL_ENV: "production", DOTS_API_MOCKS: "1" })).toBe(false);
  });

  it("answers true only in non-production with the explicit flag", () => {
    expect(mockMode({ NODE_ENV: "development", FAZER_API_MOCKS: "1" })).toBe(true);
    expect(mockMode({ NODE_ENV: "test", FAZER_API_MOCKS: "1" })).toBe(true);
    expect(mockMode({ NODE_ENV: "development", DOTS_API_MOCKS: "1" })).toBe(true);
    expect(mockMode({ NODE_ENV: "test", DOTS_API_MOCKS: "1" })).toBe(true);
  });

  it("answers false in non-production without the flag - mocks are never accidental", () => {
    expect(mockMode({ NODE_ENV: "development" })).toBe(false);
    expect(mockMode({})).toBe(false);
  });

  it("productionRuntime treats preview deployments as non-production", () => {
    expect(productionRuntime({ VERCEL_ENV: "preview" })).toBe(false);
    expect(productionRuntime({ VERCEL_ENV: "production" })).toBe(true);
  });
});

describe("hoisted routes under production env with mocks flagged", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function prodEnv() {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("FAZER_API_MOCKS", "1");
    vi.stubEnv("DOTS_API_MOCKS", "1");
  }

  function mockRequest(url: string) {
    // Even a fully-crafted mock session cookie must not engage the mock branch in production.
    return new Request(url, {
      method: "GET",
      headers: { cookie: "fazer_mock_session=ready" },
    });
  }

  it("mockMode() itself reads the live env at request time - the guard cannot be cached away", () => {
    prodEnv();
    expect(mockMode()).toBe(false);
  });

  it("GET /api/vaults/markets never serves mock markets in production", async () => {
    prodEnv();
    const { GET } = await import("@/app/api/vaults/markets/route");
    const res = await GET();
    // Any answer except a mock fixture payload: 401 unauthenticated is the expected shape here.
    expect(res.status).not.toBe(200);
    const body = await res.json().catch(() => null);
    expect(body?.borrowMarkets ?? null).toBeNull();
  });

  it("GET /api/vaults/state never serves mock positions in production", async () => {
    prodEnv();
    const { GET } = await import("@/app/api/vaults/state/route");
    const res = await GET(mockRequest("http://localhost/api/vaults/state"));
    expect(res.status).not.toBe(200);
  });

  it("GET /api/vaults/history never serves mock rows in production", async () => {
    prodEnv();
    const { GET } = await import("@/app/api/vaults/history/route");
    const res = await GET(mockRequest("http://localhost/api/vaults/history"));
    expect(res.status).not.toBe(200);
  });

  it("POST /api/vaults/action never runs a mock borrow in production", async () => {
    prodEnv();
    const { POST } = await import("@/app/api/vaults/action/route");
    const res = await POST(
      new Request("http://localhost/api/vaults/action", {
        method: "POST",
        headers: { cookie: "fazer_mock_session=ready", "content-type": "application/json" },
        body: JSON.stringify({ action: "borrow", marketId: "0xae1a30486234bf7e7ac166c7c03d9bc5f2cd8a39be2c48e73c665ac7148c3c28" }),
      }),
    );
    expect(res.status).not.toBe(200);
  });

  it("POST /api/gas/preflight never serves a mock preflight in production", async () => {
    prodEnv();
    const { POST } = await import("@/app/api/gas/preflight/route");
    const res = await POST(
      new Request("http://localhost/api/gas/preflight", {
        method: "POST",
        headers: { cookie: "fazer_mock_session=ready", "content-type": "application/json" },
        body: JSON.stringify({ flow: "vault", asset: "NVDAc", amount: "1" }),
      }),
    );
    expect(res.status).not.toBe(200);
  });
});
