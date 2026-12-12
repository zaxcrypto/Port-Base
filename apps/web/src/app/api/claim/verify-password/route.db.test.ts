import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { hashPassword } from "better-auth/crypto";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { Database } from "@/db/client";
import { identities, payments, users } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import { USDC_ADDRESS } from "@/lib/chain";
import { recipientKey } from "@/lib/escrow";
import { telegramUsernameAccountId } from "@/lib/telegram";
import type { Hex } from "viem";

let testDb: Database;
const linkedUserId = randomUUID();

vi.mock("@/db/client", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/db/client")>();
  return { ...mod, db: () => testDb };
});
vi.mock("@/lib/session", () => ({
  requireUser: vi.fn(async () => ({ id: linkedUserId, name: "Stale Holder", email: "stale@example.com" })),
  requireUserAllowingSetup: vi.fn(async () => ({ id: linkedUserId, name: "Stale Holder", email: "stale@example.com" })),
}));
vi.mock("@/lib/claim-sessions", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/claim-sessions")>();
  // No fresh OAuth claim session, only the logged-in user's linked identity can speak.
  return { ...mod, claimSession: vi.fn(async () => null) };
});
vi.mock("@/lib/rate-limit", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/rate-limit")>();
  return { ...mod, limitRequest: vi.fn(async () => null) };
});

import { POST } from "./route";

// Routes invoke the real handlers here, not through Next's pipeline, so after() has no request
// scope. The chain settlement it schedules is post-response work the tests never wait for.
vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return { ...actual, after: () => undefined };
});

const post = (body: unknown) =>
  POST(
    new NextRequest("https://fazer.example/api/claim/verify-password", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );

describeDb("claim/verify-password: stale linked usernames never prove a pseudo payment", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://fazer.example");
    vi.stubEnv("BETTER_AUTH_SECRET", "s".repeat(32));
    vi.stubEnv("GOOGLE_CLIENT_ID", "google");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "google-secret");
    t = await freshDatabase();
    testDb = t.db;
    await t.db.insert(users).values({ id: linkedUserId, name: "Stale Holder", email: "stale@example.com" });
    // The logged-in user once held @bea1, the payment is bound to the CURRENT holder of @bea1.
    await t.db.insert(identities).values({
      userId: linkedUserId,
      platform: "telegram",
      accountId: "5513112588",
      username: "bea1",
      accountCreatedAt: new Date("2024-01-01T00:00:00.000Z"),
    });
  });
  afterAll(async () => {
    await t?.drop();
    vi.unstubAllEnvs();
  });

  it("a linked identity whose username matches a pseudo-bound payment cannot verify or burn attempts", async () => {
    const pseudo = telegramUsernameAccountId("bea1");
    const id = randomUUID();
    const salt = `0x${randomUUID().replaceAll("-", "").padEnd(64, "0")}` as Hex;
    await t.db.insert(payments).values({
      id,
      senderUserId: linkedUserId,
      idempotencyKey: randomUUID(),
      requestFingerprint: `h|${id}`,
      recipientPlatform: "telegram",
      recipientAccountId: pseudo,
      recipientHandle: "bea1",
      route: "escrow",
      status: "held",
      tokenAddress: USDC_ADDRESS.toLowerCase(),
      amountUnits: 25_000_000n,
      feeUnits: 0n,
      escrowSalt: salt,
      escrowRecipientKey: recipientKey("telegram", pseudo, salt),
      escrowDepositId: 4242n,
      refundDays: 1,
      isPrivate: true,
      expiresAt: new Date(Date.now() + 20 * 60 * 60 * 1000),
      claimPasswordHash: await hashPassword("real-owners-password"),
      claimPasswordAttempts: 0,
    });

    const res = await post({ paymentId: id, platform: "telegram", password: "real-owners-password" });
    expect(res.status).toBe(404);

    const [row] = await t.db
      .select({ attempts: payments.claimPasswordAttempts })
      .from(payments)
      .where(eq(payments.id, id));
    expect(row.attempts).toBe(0);
  });
});
