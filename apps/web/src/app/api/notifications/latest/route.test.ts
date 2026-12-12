import { beforeEach, describe, expect, it, vi } from "vitest";

const requireUserMock = vi.fn();
const limitRequestMock = vi.fn();
const listLatestNotificationsMock = vi.fn();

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

vi.mock("@/lib/rate-limit", () => ({
  limitRequest: (...args: unknown[]) => limitRequestMock(...args),
}));

vi.mock("@/lib/notifications", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/notifications")>();
  return {
    ...actual,
    listLatestNotifications: (...args: unknown[]) => listLatestNotificationsMock(...args),
  };
});

import { encodeNotificationCursor } from "@/lib/notifications";
import { GET } from "./route";

describe("/api/notifications/latest route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireUserMock.mockResolvedValue({ id: "user-1" });
    limitRequestMock.mockResolvedValue(null);
  });

  it("rejects unauthenticated callers with 401 and malformed cursors with 400", async () => {
    requireUserMock.mockResolvedValueOnce(Response.json({ error: { code: "UNAUTHORIZED" } }, { status: 401 }));
    const unauth = await GET(new Request("https://fazer.pro/api/notifications/latest"));
    expect(unauth.status).toBe(401);

    const badCursor = await GET(new Request("https://fazer.pro/api/notifications/latest?since=not-a-valid-cursor"));
    expect(badCursor.status).toBe(400);

    const badLimit = await GET(new Request("https://fazer.pro/api/notifications/latest?limit=0"));
    expect(badLimit.status).toBe(400);
  });

  it("seeds initial cursor without replaying old history when since is omitted", async () => {
    const seedCursor = encodeNotificationCursor(
      new Date("2026-11-28T10:00:00.000Z"),
      "11111111-1111-4111-8111-111111111111",
    );
    listLatestNotificationsMock.mockResolvedValue({
      items: [],
      cursor: seedCursor,
      unreadCount: 2,
      etag: `W/"${seedCursor}:2"`,
    });

    const res = await GET(new Request("https://fazer.pro/api/notifications/latest"));
    expect(res.status).toBe(200);
    expect(res.headers.get("ETag")).toBe(`W/"${seedCursor}:2"`);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(listLatestNotificationsMock).toHaveBeenCalledWith(
      { fake: "db" },
      { userId: "user-1", since: null, limit: 5, networkMode: "mainnet" },
    );
    expect(await res.json()).toEqual({
      items: [],
      cursor: seedCursor,
      unreadCount: 2,
    });
  });

  it("returns unseen delta items after since and 304 Not Modified when ETag matches", async () => {
    const prevCursor = encodeNotificationCursor(
      new Date("2026-11-28T10:00:00.000Z"),
      "11111111-1111-4111-8111-111111111111",
    );
    const nextCursor = encodeNotificationCursor(
      new Date("2026-11-28T10:01:00.000Z"),
      "22222222-2222-4222-8222-222222222222",
    );
    const deltaItem = {
      id: "22222222-2222-4222-8222-222222222222",
      type: "payment",
      category: "payment",
      title: "USDC Received",
      body: "Received 10.00 USDC from @jerallaire on Arc Testnet.",
      summary: "Received 10.00 USDC from @jerallaire",
      createdAt: "2026-11-28T10:01:00.000Z",
      url: "/activity",
    };

    listLatestNotificationsMock.mockResolvedValue({
      items: [deltaItem],
      cursor: nextCursor,
      unreadCount: 3,
      activeCallId: "call-ringing-1",
      liveCallId: "call-ringing-1",
      etag: `W/"${nextCursor}:3"`,
    });

    const res200 = await GET(
      new Request(`https://fazer.pro/api/notifications/latest?since=${encodeURIComponent(prevCursor)}&limit=3`),
    );
    expect(res200.status).toBe(200);
    expect(listLatestNotificationsMock).toHaveBeenCalledWith(
      { fake: "db" },
      { userId: "user-1", since: prevCursor, limit: 3, networkMode: "mainnet" },
    );
    expect(await res200.json()).toEqual({
      items: [deltaItem],
      cursor: nextCursor,
      unreadCount: 3,
      activeCallId: "call-ringing-1",
      liveCallId: "call-ringing-1",
    });

    const res304 = await GET(
      new Request(`https://fazer.pro/api/notifications/latest?since=${encodeURIComponent(nextCursor)}`, {
        headers: { "If-None-Match": `W/"${nextCursor}:3"` },
      }),
    );
    expect(res304.status).toBe(304);
    expect(res304.headers.get("ETag")).toBe(`W/"${nextCursor}:3"`);

    const queryEtag304 = await GET(
      new Request(
        `https://fazer.pro/api/notifications/latest?since=${encodeURIComponent(nextCursor)}&etag=${encodeURIComponent(`W/"${nextCursor}:3"`)}`,
      ),
    );
    expect(queryEtag304.status).toBe(304);
    expect(queryEtag304.headers.get("ETag")).toBe(`W/"${nextCursor}:3"`);
  });
});
