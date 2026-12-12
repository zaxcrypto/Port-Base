import { beforeEach, describe, expect, it, vi } from "vitest";

const requireUserMock = vi.fn();
const loadRefundsMock = vi.fn();

// The App Lock read enforcement queries settings/PIN/lock rows through drizzle's select chain.
// `select` is defined non-enumerably so the `{ fake: "db" }` deep-equality assertions below keep
// comparing exactly what they always did. Empty rows mean no Payment PIN exists, so enforcement
// disengages exactly as it does for a real PIN-less user and the domain logic runs unimpeded.
const appLockReadSelect = () => ({
  from: () => ({
    where: () => ({
      limit: async () => [] as unknown[],
    }),
  }),
});

function fakeDb() {
  const fake = { fake: "db" };
  Object.defineProperty(fake, "select", { value: appLockReadSelect, enumerable: false });
  return fake;
}

const dbMock = vi.fn(() => fakeDb());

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

vi.mock("@/lib/refunds", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/refunds")>();
  return {
    ...actual,
    loadRefunds: (...args: unknown[]) => loadRefundsMock(...args),
  };
});

import { GET } from "./route";

const req = (qs = "") => new Request(`https://fazer.pro/api/refunds${qs}`);

const EMPTY_PAGE = {
  items: [],
  readyItems: [],
  summary: {
    readyTotalUsdc: "0.00",
    readyCount: 0,
    waitingTotalUsdc: "0.00",
    waitingCount: 0,
    refundedCount: 0,
    allCount: 0,
  },
  pagination: { hasMore: false, nextOffset: 0 },
  appliedStatus: "all" as const,
};

describe("/api/refunds route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireUserMock.mockResolvedValue({ id: "user-1" });
    loadRefundsMock.mockResolvedValue(EMPTY_PAGE);
  });

  it("returns 401 when the request has no session", async () => {
    requireUserMock.mockResolvedValue(new Response("unauthorized", { status: 401 }));
    const res = await GET(req());
    expect(res.status).toBe(401);
    expect(loadRefundsMock).not.toHaveBeenCalled();
  });

  it("scopes strictly to the signed-in sender with auto status + default pagination", async () => {
    loadRefundsMock.mockResolvedValue({
      ...EMPTY_PAGE,
      summary: { ...EMPTY_PAGE.summary, readyCount: 1 },
      appliedStatus: "ready" as const,
    });
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(loadRefundsMock).toHaveBeenCalledWith(dbMock(), "user-1", {
      status: "auto",
      q: undefined,
      platforms: undefined,
      limit: 10,
      offset: 0,
      networkMode: "mainnet",
    });
    const body = await res.json();
    expect(body.summary.readyCount).toBe(1);
    expect(body.appliedStatus).toBe("ready");
  });

  it("parses status, q, platforms, limit, and offset query params", async () => {
    await GET(req("?status=refunded&q=zax&platforms=x,telegram&limit=15&offset=20"));
    expect(loadRefundsMock).toHaveBeenCalledWith(dbMock(), "user-1", {
      status: "refunded",
      q: "zax",
      platforms: ["x", "telegram"],
      limit: 15,
      offset: 20,
      networkMode: "mainnet",
    });
  });

  it("clamps limit above 20, drops unknown platforms, and ignores bad status", async () => {
    await GET(req("?status=bogus&platforms=x,myspace,telegram&limit=99&offset=-5"));
    expect(loadRefundsMock).toHaveBeenCalledWith(dbMock(), "user-1", {
      status: "auto",
      q: undefined,
      platforms: ["x", "telegram"],
      limit: 20,
      offset: 0,
      networkMode: "mainnet",
    });
  });
});
