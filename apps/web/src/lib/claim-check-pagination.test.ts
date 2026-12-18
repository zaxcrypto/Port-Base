import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Database } from "@/db/client";
import {
  CLAIM_CHECK_PAGE_SIZE,
  decodeClaimCursor,
  encodeClaimCursor,
  listClaimableEnrichedPage,
} from "./claims";

const claimsSrc = readFileSync(join(__dirname, "claims.ts"), "utf8");
const routeSrc = readFileSync(join(__dirname, "..", "app", "api", "claim", "check", "route.ts"), "utf8");
const flowSrc = readFileSync(join(__dirname, "..", "app", "claim", "claim-flow.tsx"), "utf8");

/** A chainable drizzle stand-in: every query method returns itself, awaiting yields the queued rows. */
function queryRows(rows: unknown[]) {
  const proxy: unknown = new Proxy(() => undefined, {
    get(_t, prop) {
      if (prop === "then") {
        return (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
          Promise.resolve(rows).then(resolve, reject);
      }
      return () => proxy;
    },
    apply() {
      return proxy;
    },
  });
  return proxy;
}

function fakeDb(rows: unknown[]): Database {
  return { select: () => queryRows(rows) } as unknown as Database;
}

const joinedRow = (id: string, createdAt: string) => ({
  payment: {
    id,
    amountUnits: 1_200_000n,
    feeUnits: 200_000n,
    claimFeeUnits: 0n,
    createdAt: new Date(createdAt),
    expiresAt: new Date("2027-01-18T10:00:00.000Z"),
    networkMode: "testnet",
    tokenSymbol: "USDC",
    tokenDecimals: 6,
    txHash: null,
    isPrivate: false,
    replyClaim: false,
    claimCode: null,
    claimPasswordHash: null,
    recipientHandle: null,
  },
  profileUsername: "vas_dev",
  profileDisplayName: "Vas",
  profileAvatarUrl: null,
  senderWalletAddress: null,
  senderPlatformUsername: null,
});

const account = { platform: "x" as const, accountId: "44196397" };
const now = new Date("2027-01-01T00:00:00.000Z");

describe("claim cursor encoding", () => {
  it("round-trips a (createdAt, id) pair through base64url JSON", () => {
    const createdAt = new Date("2026-12-12T10:00:00.000Z");
    const raw = encodeClaimCursor({ createdAt, id: "9f1c2abc-1234-4abc-9def-0000000000aa" });
    expect(raw).toMatch(/^[A-Za-z0-9_-]+$/);
    const decoded = decodeClaimCursor(raw);
    expect(decoded?.id).toBe("9f1c2abc-1234-4abc-9def-0000000000aa");
    expect(decoded?.createdAt.toISOString()).toBe(createdAt.toISOString());
  });

  it("accepts an ISO string createdAt", () => {
    const raw = encodeClaimCursor({ createdAt: "2026-12-12T10:00:00.000Z", id: "x1" });
    expect(decodeClaimCursor(raw)?.id).toBe("x1");
  });

  it("rejects malformed input with null", () => {
    for (const bad of [
      "",
      "!!!not-base64url!!!",
      Buffer.from("not json").toString("base64url"),
      Buffer.from("{}").toString("base64url"),
      Buffer.from(JSON.stringify({ c: "not-a-date", i: "x" })).toString("base64url"),
      Buffer.from(JSON.stringify({ c: "2026-12-12T10:00:00.000Z", i: "" })).toString("base64url"),
      Buffer.from(JSON.stringify({ c: "2026-12-12T10:00:00.000Z" })).toString("base64url"),
      Buffer.from(JSON.stringify([1, 2])).toString("base64url"),
    ]) {
      expect(decodeClaimCursor(bad), bad).toBeNull();
    }
  });
});

describe("listClaimableEnrichedPage", () => {
  it("serves a full page, sets hasMore and a decodable nextCursor from the last row", async () => {
    const rows = Array.from({ length: CLAIM_CHECK_PAGE_SIZE + 1 }, (_, i) =>
      joinedRow(`id-${i}`, `2026-12-12T10:${String(i).padStart(2, "0")}:00.000Z`),
    );
    const db = fakeDb(rows);
    const page = await listClaimableEnrichedPage(db, account, { now });
    expect(page.payments).toHaveLength(30);
    expect(page.hasMore).toBe(true);
    const decoded = decodeClaimCursor(page.nextCursor!);
    expect(decoded?.id).toBe("id-29");
    expect(decoded?.createdAt.toISOString()).toBe("2026-12-12T10:29:00.000Z");
  });

  it("reports hasMore false and a null cursor on a short last page", async () => {
    const db = fakeDb([joinedRow("only", "2026-12-12T10:00:00.000Z")]);
    const page = await listClaimableEnrichedPage(db, account, { now });
    expect(page.payments).toHaveLength(1);
    expect(page.hasMore).toBe(false);
    expect(page.nextCursor).toBeNull();
  });

  it("clamps limit into 1..30 and defaults to 30", async () => {
    const db = fakeDb([joinedRow("a", "2026-12-12T10:00:00.000Z"), joinedRow("b", "2026-12-12T09:00:00.000Z")]);
    const page = await listClaimableEnrichedPage(db, account, { now, limit: 1 });
    expect(page.payments).toHaveLength(1);
    expect(page.hasMore).toBe(true);
    expect(page.nextCursor).not.toBeNull();
    expect(claimsSrc).toContain("Math.min(Math.max(rawLimit, 1), CLAIM_CHECK_PAGE_SIZE)");
    expect(claimsSrc).toContain(".limit(limit + 1)");
  });

  it("keyset-paginates on (created_at DESC, id DESC) without OFFSET or COUNT(*)", () => {
    expect(claimsSrc).toContain(".orderBy(desc(payments.createdAt), desc(payments.id))");
    expect(claimsSrc).toContain("lt(payments.createdAt, cursor.createdAt)");
    expect(claimsSrc).toContain("eq(payments.createdAt, cursor.createdAt), lt(payments.id, cursor.id)");
    expect(claimsSrc).not.toMatch(/offset\(|count\(\*|COUNT\(\*\)/i);
    expect(claimsSrc).toContain("Buffer.from(raw, \"base64url\")");
  });
});

describe("GET /api/claim/check pagination contract", () => {
  it("rejects a malformed cursor with 400 and a bad limit with 400", () => {
    expect(routeSrc).toContain('apiError(400, "BAD_REQUEST", "Invalid cursor")');
    expect(routeSrc).toContain('apiError(400, "BAD_REQUEST", "Invalid limit")');
    expect(routeSrc).toContain("decodeClaimCursor(cursorParam)");
  });

  it("skips the nudge writes on cursor pages and returns hasMore/nextCursor", () => {
    expect(routeSrc).toContain("if (!cursor) {");
    const nudgeIdx = routeSrc.indexOf("if (!cursor) {");
    expect(routeSrc.indexOf("nudgePendingDeposits", nudgeIdx)).toBeGreaterThan(nudgeIdx);
    expect(routeSrc).toContain("listClaimableEnrichedPage(database, targetAccount, { includePrivate: false, networkMode: mode, limit, cursor })");
    expect(routeSrc).toContain("hasMore: page.hasMore");
    expect(routeSrc).toContain("nextCursor: page.nextCursor");
  });
});

describe("claim-flow load-more wiring", () => {
  it("renders an explicit Load 30 more button only while a next cursor exists", () => {
    expect(flowSrc).toContain('"Load 30 more"');
    expect(flowSrc).toContain("&cursor=${encodeURIComponent(cursor)}");
    expect(flowSrc).toContain("loadingMore");
    expect(flowSrc).toContain("seen.has(p.id)");
  });
});
