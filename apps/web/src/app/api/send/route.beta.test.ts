import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Mode-scoped beta enforcement on the outbound transfer routes. The beta check fires before any
 * parsing, step-up or payment work, so the mocks below cover exactly what executes up to that
 * point; module-level imports load for real (they are env-safe in tests).
 */

const requireUserMock = vi.fn();
const requireMainnetBetaMock = vi.fn();

vi.mock("next/server", () => ({
  connection: vi.fn(async () => {}),
}));

vi.mock("@/db/client", () => ({
  // The beta checkpoint never reaches the database in these tests, but db() alone throws
  // without DATABASE_URL - a benign shell keeps the enforcement path walkable.
  db: () => ({}),
  ensureDbWarm: vi.fn(async () => {}),
}));

vi.mock("@/lib/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/session")>()),
  requireUser: () => requireUserMock(),
}));

vi.mock("@/lib/beta-access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/beta-access")>()),
  requireMainnetBetaAccess: () => requireMainnetBetaMock(),
}));

vi.mock("@/lib/api/mocks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/mocks")>()),
  mockMode: () => false,
  mockSend: vi.fn(),
}));

import { POST as sendPost } from "./route";
import { POST as cryptoPost } from "./crypto/route";
import { POST as fazerPost } from "./fazer/route";

const mainnetReq = () =>
  new Request("https://fazer.pro/api/send", {
    method: "POST",
    headers: { "content-type": "application/json", "x-fazer-network-mode": "mainnet" },
    body: JSON.stringify({}),
  });
const testnetReq = () =>
  new Request("https://fazer.pro/api/send", {
    method: "POST",
    headers: { "content-type": "application/json", "x-fazer-network-mode": "testnet" },
    body: JSON.stringify({}),
  });

const routes = [
  ["send", sendPost],
  ["send/crypto", cryptoPost],
  ["send/fazer", fazerPost],
] as const;

describe("outbound transfer routes scope the beta gate to mainnet", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireUserMock.mockResolvedValue({ id: "user-1", email: "user@example.com" });
    requireMainnetBetaMock.mockResolvedValue(
      Response.json(
        { error: { code: "MAINNET_BETA_ACCESS_REQUIRED", message: "Mainnet is in private beta." } },
        { status: 403 },
      ),
    );
  });

  for (const [label, post] of routes) {
    it(`${label}: a gated user on mainnet is refused with 403 MAINNET_BETA_ACCESS_REQUIRED`, async () => {
      const res = await post(mainnetReq());
      expect(res.status).toBe(403);
      const body = await res.json();
      expect(body.error.code).toBe("MAINNET_BETA_ACCESS_REQUIRED");
    });

    it(`${label}: the beta gate is never consulted on testnet`, async () => {
      // The request body is deliberately malformed: the point is that execution sails past the
      // beta checkpoint and fails later at validation, which proves testnet is ungated.
      await post(testnetReq());
      expect(requireMainnetBetaMock).not.toHaveBeenCalled();
    });
  }
});
