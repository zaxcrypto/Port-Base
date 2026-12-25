import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { payments, users } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import type { ScopedActivityItem } from "./asset-activity";

vi.mock("next/server", () => ({ connection: vi.fn(async () => {}) }));
vi.mock("@/lib/rate-limit", () => ({ clientIp: () => "127.0.0.1", limitRequest: vi.fn(async () => null) }));
vi.mock("@/lib/app-lock", () => ({ requireAppLockReadAccess: vi.fn(async () => null) }));

const state = vi.hoisted(() => ({ userId: "", database: null as unknown }));
vi.mock("@/lib/session", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/session")>();
  return { ...original, requireUser: vi.fn(async () => ({ id: state.userId })) };
});
vi.mock("@/db/client", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/db/client")>();
  return { ...original, db: () => state.database };
});

// paymentView builds claim URLs from the auth env; the handler fails closed without it.
process.env.BETTER_AUTH_SECRET ??= "asset-activity-test-secret-0123456789";
process.env.BETTER_AUTH_URL ??= "http://localhost:3000";
process.env.GOOGLE_CLIENT_ID ??= "test-google-client-id";
process.env.GOOGLE_CLIENT_SECRET ??= "test-google-client-secret";
process.env.CLAIM_LINK_SECRET ??= "asset-activity-claim-secret-0123456789";

const USDC_ADDRESS = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";

function get(url: string) {
  return new Request(url, { method: "GET" });
}

/**
 * The paginated sibling endpoint behind the nested Transaction history view: strict 20-row
 * pages and kind filters over the same scoped ledger /api/asset-detail previews.
 */
describeDb("GET /api/asset-activity", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    t = await freshDatabase();
    state.database = t.db;
  });
  afterAll(async () => {
    await t?.drop();
  });

  function paymentRow(senderId: string, recipientId: string, createdAt: Date) {
    return {
      senderUserId: senderId,
      recipientUserId: recipientId,
      idempotencyKey: randomUUID(),
      requestFingerprint: `fp:${randomUUID()}`,
      recipientAccountId: "0",
      recipientHandle: "someone",
      route: "direct",
      status: "completed",
      tokenAddress: USDC_ADDRESS,
      tokenSymbol: "USDC",
      amountUnits: 1_000_000n,
      createdAt,
    } as const;
  }

  it("paginates strictly and applies kind filters", async () => {
    const viewer = randomUUID();
    const other = randomUUID();
    await t.db.insert(users).values([
      { id: viewer, name: "V", email: `${viewer}@example.com` },
      { id: other, name: "O", email: `${other}@example.com` },
    ]);
    state.userId = viewer;

    const base = new Date("2026-01-01T00:00:00.000Z").getTime();
    // 12 outgoing sends + 3 incoming receives, minutes apart, newest last.
    const rows = [
      ...Array.from({ length: 12 }, (_, i) => paymentRow(viewer, other, new Date(base + i * 60_000))),
      ...Array.from({ length: 3 }, (_, i) => paymentRow(other, viewer, new Date(base + (12 + i) * 60_000))),
    ];
    await t.db.insert(payments).values(rows);

    const { GET } = await import("@/app/api/asset-activity/route");

    const page1 = await (await GET(get("http://localhost/api/asset-activity?symbol=USDC&page=1&pageSize=20"))).json();
    expect(page1.items.length).toBeLessThanOrEqual(20);
    expect(page1.items.length).toBe(15);
    expect(page1.page).toBe(1);
    expect(page1.pageSize).toBe(20);
    expect(page1.total).toBe(15);
    expect(page1.hasMore).toBe(false);

    const p1 = await (await GET(get("http://localhost/api/asset-activity?symbol=USDC&page=1&pageSize=5"))).json();
    const p2 = await (await GET(get("http://localhost/api/asset-activity?symbol=USDC&page=2&pageSize=5"))).json();
    expect(p1.items).toHaveLength(5);
    expect(p2.items).toHaveLength(5);
    const ids = new Set(p1.items.map((i: ScopedActivityItem) => i.id));
    for (const item of p2.items as ScopedActivityItem[]) expect(ids.has(item.id)).toBe(false);

    const received = await (await GET(get("http://localhost/api/asset-activity?symbol=USDC&filter=received"))).json();
    expect(received.items.length).toBe(3);
    for (const item of received.items as ScopedActivityItem[]) {
      expect(["received", "refund"]).toContain(item.kind);
    }
    const sent = await (await GET(get("http://localhost/api/asset-activity?symbol=USDC&filter=sent"))).json();
    expect(sent.items.length).toBe(12);
    for (const item of sent.items as ScopedActivityItem[]) expect(item.kind).toBe("sent");
  });

  it("404s unknown assets and 400s bad filters", async () => {
    const { GET } = await import("@/app/api/asset-activity/route");
    expect((await GET(get("http://localhost/api/asset-activity?symbol=NOPEc"))).status).toBe(404);
    expect((await GET(get("http://localhost/api/asset-activity?symbol=USDC&filter=bogus"))).status).toBe(400);
  });
});
