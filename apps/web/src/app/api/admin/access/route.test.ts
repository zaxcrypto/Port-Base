import { beforeEach, describe, expect, it, vi } from "vitest";

const requireAdminMock = vi.fn();
const logAdminActionMock = vi.fn(async (...args: unknown[]) => {
  void args;
});
const getRuntimeConfigMock = vi.fn();
const writeRuntimeConfigMock = vi.fn();
let codeRows: { code: string; maxUses: number; usedCount: number; expiresAt: Date | null; createdAt: Date }[] = [];
let insertedCodes: Record<string, unknown>[] = [];
let insertError: Error | null = null;
let deleteResult: { code: string }[] = [];

const dbMock = {
  select: () => ({
    from: () => ({
      orderBy: () => ({
        limit: async () => codeRows,
      }),
    }),
  }),
  insert: () => ({
    values: async (values: Record<string, unknown>) => {
      if (insertError) throw insertError;
      insertedCodes.push(values);
    },
  }),
  delete: () => ({
    where: () => ({
      returning: async () => deleteResult,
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

vi.mock("@/lib/admin", () => ({
  requireAdmin: () => requireAdminMock(),
  logAdminAction: (...args: unknown[]) => logAdminActionMock(...args),
}));

vi.mock("@/lib/runtime-config", () => ({
  getRuntimeConfig: () => getRuntimeConfigMock(),
  writeRuntimeConfig: (db: unknown, patch: unknown) => writeRuntimeConfigMock(db, patch),
}));

vi.mock("@/lib/rate-limit", () => ({
  limitRequest: vi.fn(async () => null),
}));

const ADMIN = { id: "admin-1", email: "admin@example.com" };
const CONFIG = { defaultNetworkMode: "testnet", mainnetAccessMode: "private", updatedAt: new Date("2026-12-16T00:00:00Z") };

function put(body: unknown) {
  return new Request("http://localhost/api/admin/access", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("admin access routes", () => {
  beforeEach(() => {
    vi.resetModules();
    requireAdminMock.mockReset();
    logAdminActionMock.mockClear();
    getRuntimeConfigMock.mockReset();
    writeRuntimeConfigMock.mockReset();
    codeRows = [];
    insertedCodes = [];
    insertError = null;
    deleteResult = [];
    requireAdminMock.mockResolvedValue(ADMIN);
    getRuntimeConfigMock.mockResolvedValue(CONFIG);
    writeRuntimeConfigMock.mockResolvedValue(CONFIG);
  });

  it("GET refuses non-admins exactly as requireAdmin answers", async () => {
    requireAdminMock.mockResolvedValue(Response.json({ error: { code: "UNAUTHORIZED" } }, { status: 403 }));
    const { GET } = await import("./route");
    const res = await GET();
    expect(res.status).toBe(403);
  });

  it("GET returns the stored config, the effective env-aware resolution, and the codes list", async () => {
    codeRows = [
      { code: "fazer-abc", maxUses: 5, usedCount: 2, expiresAt: null, createdAt: new Date("2026-12-01T10:00:00Z") },
    ];
    const { GET } = await import("./route");
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.config.defaultNetworkMode).toBe("testnet");
    expect(body.config.mainnetAccessMode).toBe("private");
    expect(body.effective.envMainnetAccessMode).toBeDefined();
    expect(body.codes).toHaveLength(1);
    expect(body.codes[0]).toMatchObject({ code: "fazer-abc", maxUses: 5, usedCount: 2, expiresAt: null });
  });

  it("PUT writes the runtime toggles, audits the change, and returns the stored config", async () => {
    const { PUT } = await import("./route");
    const res = await PUT(put({ mainnetAccessMode: "public" }));
    expect(res.status).toBe(200);
    expect(writeRuntimeConfigMock).toHaveBeenCalledWith(expect.anything(), { mainnetAccessMode: "public" });
    expect(logAdminActionMock).toHaveBeenCalledWith(
      ADMIN,
      "runtime_config.update",
      expect.objectContaining({ mainnetAccessMode: "public" }),
    );
    const body = await res.json();
    expect(body.config.mainnetAccessMode).toBe("private");
  });

  it("PUT rejects empty patches and invalid enum values with 400", async () => {
    const { PUT } = await import("./route");
    expect((await PUT(put({}))).status).toBe(400);
    expect((await PUT(put({ mainnetAccessMode: "open" }))).status).toBe(400);
    expect((await PUT(put({ defaultNetworkMode: "testnets" }))).status).toBe(400);
    expect(writeRuntimeConfigMock).not.toHaveBeenCalled();
  });

  it("PUT accepts null clears back to the env fallback", async () => {
    const { PUT } = await import("./route");
    const res = await PUT(put({ defaultNetworkMode: null, mainnetAccessMode: null }));
    expect(res.status).toBe(200);
    expect(writeRuntimeConfigMock).toHaveBeenCalledWith(expect.anything(), {
      defaultNetworkMode: null,
      mainnetAccessMode: null,
    });
  });

  it("POST codes normalizes a custom code exactly as redemption expects", async () => {
    const { POST } = await import("./codes/route");
    const res = await POST(
      new Request("http://localhost/api/admin/access/codes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: "  FAZER-Team-2026  ", maxUses: 25 }),
      }),
    );
    expect(res.status).toBe(201);
    expect(insertedCodes[0]).toMatchObject({ code: "fazer-team-2026", maxUses: 25, expiresAt: null });
    expect(logAdminActionMock).toHaveBeenCalledWith(ADMIN, "beta_code.create", expect.objectContaining({ code: "fazer-team-2026" }));
  });

  it("POST codes auto-generates an unambiguous fazer- code when none is given", async () => {
    const { POST } = await import("./codes/route");
    const res = await POST(
      new Request("http://localhost/api/admin/access/codes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ maxUses: 1 }),
      }),
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.code).toMatch(/^fazer-[abcdefghjkmnpqrstuvwxyz23456789]{10}$/);
    expect(insertedCodes[0].maxUses).toBe(1);
  });

  it("POST codes answers 409 on duplicates and 400 on past expiry", async () => {
    const { POST } = await import("./codes/route");
    insertError = new Error("duplicate key value violates unique constraint");
    const dup = await POST(
      new Request("http://localhost/api/admin/access/codes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: "fazer-dupe" }),
      }),
    );
    expect(dup.status).toBe(409);

    insertError = null;
    const past = await POST(
      new Request("http://localhost/api/admin/access/codes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: "fazer-past", expiresAt: new Date(Date.now() - 60_000).toISOString() }),
      }),
    );
    expect(past.status).toBe(400);
  });

  it("DELETE revokes an existing code with an audit record and 404s a missing one", async () => {
    const { DELETE } = await import("./codes/[code]/route");
    deleteResult = [{ code: "fazer-gone" }];
    const ok = await DELETE(new Request("http://localhost/api/admin/access/codes/fazer-gone", { method: "DELETE" }), {
      params: Promise.resolve({ code: "fazer-gone" }),
    });
    expect(ok.status).toBe(200);
    expect(logAdminActionMock).toHaveBeenCalledWith(ADMIN, "beta_code.revoke", { code: "fazer-gone" });

    deleteResult = [];
    const missing = await DELETE(new Request("http://localhost/api/admin/access/codes/fazer-nope", { method: "DELETE" }), {
      params: Promise.resolve({ code: "fazer-nope" }),
    });
    expect(missing.status).toBe(404);
  });
});
