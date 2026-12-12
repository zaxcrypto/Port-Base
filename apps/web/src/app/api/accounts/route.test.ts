import { beforeEach, describe, expect, it, vi } from "vitest";

const requireUserMock = vi.fn();
const limitRequestMock = vi.fn();
const linkedIdentityMock = vi.fn();
const ensureGoogleMock = vi.fn();
const dbMock = vi.fn(() => ({ fake: "db" }));

vi.mock("next/server", () => ({
  connection: vi.fn(async () => {}),
}));

vi.mock("@/db/client", () => ({
  db: () => dbMock(),
}));

vi.mock("@/lib/api/mocks", () => ({
  mockMode: () => false,
  MOCK: { linked: {} },
}));

vi.mock("@/lib/session", () => ({
  requireUser: () => requireUserMock(),
}));

vi.mock("@/lib/rate-limit", () => ({
  limitRequest: (...args: unknown[]) => limitRequestMock(...args),
}));

vi.mock("@/lib/identities", () => ({
  linkedIdentity: (...args: unknown[]) => linkedIdentityMock(...args),
}));

vi.mock("@/lib/google", () => ({
  ensureUserGoogleIdentity: (...args: unknown[]) => ensureGoogleMock(...args),
}));

import { GET } from "./route";
import { linkedAccountsResponse } from "@/lib/api/contract";

const xAcct = { accountId: "1449", username: "dev" };
const tgAcct = { accountId: "777888999", username: "dev" };

describe("/api/accounts route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireUserMock.mockResolvedValue({ id: "user-auth-1" });
    limitRequestMock.mockResolvedValue(null);
    linkedIdentityMock.mockImplementation(async (_db: unknown, _uid: string, platform: string) =>
      platform === "x" ? xAcct : platform === "telegram" ? tgAcct : null,
    );
    ensureGoogleMock.mockResolvedValue({ accountId: "1000000000000000001", username: "dev@fazer.pro" });
  });

  it("returns all five provider keys in one response", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(linkedAccountsResponse.safeParse(body).success).toBe(true);
    expect(body.accounts).toEqual({
      x: xAcct,
      github: null,
      discord: null,
      telegram: tgAcct,
      google: { accountId: "1000000000000000001", username: "dev@fazer.pro" },
    });
  });

  it("runs one batched rate limit keyed to the user, not per platform", async () => {
    await GET();
    expect(limitRequestMock).toHaveBeenCalledTimes(1);
    expect(limitRequestMock).toHaveBeenCalledWith("account-read:all:user-auth-1", 60);
  });

  it("resolves all identities against one db handle", async () => {
    await GET();
    expect(dbMock).toHaveBeenCalledTimes(1);
    expect(linkedIdentityMock).toHaveBeenCalledTimes(4);
    expect(ensureGoogleMock).toHaveBeenCalledTimes(1);
  });

  it("returns 401 when signed out", async () => {
    requireUserMock.mockResolvedValue(Response.json({ error: { code: "UNAUTHORIZED" } }, { status: 401 }));
    const res = await GET();
    expect(res.status).toBe(401);
    expect(linkedIdentityMock).not.toHaveBeenCalled();
  });
});
