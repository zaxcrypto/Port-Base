import { beforeEach, describe, expect, it, vi } from "vitest";

const requireUserMock = vi.fn();
const limitRequestMock = vi.fn();
const listNotificationsMock = vi.fn();
const deleteAllNotificationsMock = vi.fn();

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

vi.mock("@/lib/api/mocks", () => ({
  mockMode: () => false,
  mockListNotifications: vi.fn(),
  mockDeleteAllNotifications: vi.fn(),
}));

vi.mock("@/lib/session", () => ({
  requireUser: () => requireUserMock(),
}));

vi.mock("@/lib/rate-limit", () => ({
  limitRequest: (...args: unknown[]) => limitRequestMock(...args),
}));

vi.mock("@/lib/notifications", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/notifications")>();
  return {
    ...actual,
    listNotifications: (...args: unknown[]) => listNotificationsMock(...args),
    deleteAllNotifications: (...args: unknown[]) => deleteAllNotificationsMock(...args),
  };
});

import { DELETE, GET } from "./route";

describe("/api/notifications route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireUserMock.mockResolvedValue({ id: "user-auth-1" });
    limitRequestMock.mockResolvedValue(null);
  });

  it("strictly caps limit at 10 and forwards page + filter to listNotifications", async () => {
    listNotificationsMock.mockResolvedValue({
      items: [],
      notifications: [],
      unreadCount: 0,
      page: 2,
      pageSize: 10,
      totalCount: 25,
      totalPages: 3,
      hasPrevious: true,
      hasNext: true,
    });

    const req = new Request("https://fazer.pro/api/notifications?page=2&limit=50&filter=payments");
    const res = await GET(req);
    expect(res.status).toBe(200);
    expect(listNotificationsMock).toHaveBeenCalledWith(
      { fake: "db" },
      {
        userId: "user-auth-1",
        page: 2,
        limit: 10,
        filter: "payments",
        type: undefined,
        networkMode: "mainnet",
      },
    );
    const body = await res.json();
    expect(body.pageSize).toBe(10);
    expect(body.totalPages).toBe(3);
    expect(body.hasPrevious).toBe(true);
    expect(body.hasNext).toBe(true);
  });

  it("rejects invalid page and filter query params with 400", async () => {
    const badPage = await GET(new Request("https://fazer.pro/api/notifications?page=0"));
    expect(badPage.status).toBe(400);

    const badFilter = await GET(new Request("https://fazer.pro/api/notifications?filter=invalid"));
    expect(badFilter.status).toBe(400);
  });

  it("DELETE permanently deletes only the authenticated user's notifications", async () => {
    deleteAllNotificationsMock.mockResolvedValue({ deletedCount: 14, unreadCount: 0 });

    const res = await DELETE(new Request("http://localhost/api/notifications", { method: "DELETE" }));
    expect(res.status).toBe(200);
    expect(deleteAllNotificationsMock).toHaveBeenCalledWith({ fake: "db" }, "user-auth-1", "mainnet");
    expect(await res.json()).toEqual({ deletedCount: 14, unreadCount: 0 });
  });
});
