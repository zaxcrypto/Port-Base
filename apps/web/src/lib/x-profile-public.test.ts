import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Database } from "@/db/client";
import { getXProfilePublic, normalizeXHandle, normalizeXUserId, publicSenderFromRow, unitsToDecimalString } from "./x-profile-public";

const libSrc = readFileSync(join(__dirname, "x-profile-public.ts"), "utf8");
const routeSrc = readFileSync(join(__dirname, "..", "app", "api", "public", "x-profile", "route.ts"), "utf8");

describe("normalizeXHandle", () => {
  it("lowercases, strips a leading @, and accepts X grammar", () => {
    expect(normalizeXHandle("@DongBnb")).toBe("dongbnb");
    expect(normalizeXHandle("jesse")).toBe("jesse");
    expect(normalizeXHandle("  @ABC_def123  ")).toBe("abc_def123");
    expect(normalizeXHandle("a")).toBe("a");
    expect(normalizeXHandle("123456789012345")).toBe("123456789012345");
  });

  it("rejects malformed, empty, overlong and foreign handles", () => {
    expect(normalizeXHandle("")).toBeNull();
    expect(normalizeXHandle("@")).toBeNull();
    expect(normalizeXHandle("has space")).toBeNull();
    expect(normalizeXHandle("with-dash")).toBeNull();
    expect(normalizeXHandle("with.dot")).toBeNull();
    expect(normalizeXHandle("1234567890123456")).toBeNull();
    expect(normalizeXHandle(null)).toBeNull();
    expect(normalizeXHandle(undefined)).toBeNull();
    expect(normalizeXHandle(42)).toBeNull();
    expect(normalizeXHandle("../admin")).toBeNull();
  });
});

describe("normalizeXUserId", () => {
  it("accepts numeric X user IDs up to 19 digits", () => {
    expect(normalizeXUserId("44196397")).toBe("44196397");
    expect(normalizeXUserId("  1234567890123456789  ")).toBe("1234567890123456789");
    expect(normalizeXUserId("7")).toBe("7");
  });

  it("rejects anything that is not a bare numeric string", () => {
    expect(normalizeXUserId("")).toBeNull();
    expect(normalizeXUserId("  ")).toBeNull();
    expect(normalizeXUserId("12345678901234567890")).toBeNull();
    expect(normalizeXUserId("12a34")).toBeNull();
    expect(normalizeXUserId("jesse")).toBeNull();
    expect(normalizeXUserId("1.5")).toBeNull();
    expect(normalizeXUserId("-42")).toBeNull();
    expect(normalizeXUserId(null)).toBeNull();
    expect(normalizeXUserId(undefined)).toBeNull();
    expect(normalizeXUserId(42)).toBeNull();
  });
});

describe("unitsToDecimalString", () => {
  it("formats base units without rounding and trims trailing zeros", () => {
    expect(unitsToDecimalString(250_000_000n, 6)).toBe("250");
    expect(unitsToDecimalString(117_200_000n, 8)).toBe("1.172");
    expect(unitsToDecimalString(1n, 8)).toBe("0.00000001");
    expect(unitsToDecimalString(6_941_090_000n, 6)).toBe("6941.09");
    expect(unitsToDecimalString(0n, 6)).toBe("0");
  });

  it("never emits exponential notation or floating point noise", () => {
    expect(unitsToDecimalString(63n, 8)).toBe("0.00000063");
    expect(unitsToDecimalString(10n, 1)).toBe("1");
    expect(unitsToDecimalString(123456789n, 2)).toBe("1234567.89");
  });
});

describe("publicSenderFromRow", () => {
  const row = (over: Partial<Parameters<typeof publicSenderFromRow>[0]> = {}) => ({
    senderDisplayName: "Vas",
    senderUsername: "vas_dev",
    senderAvatarUrl: "/ai-avatars/nova-ai.svg",
    senderIsPrivate: false,
    ...over,
  });

  it("collapses a private profile or a missing display name to the anonymous Fazer user", () => {
    const anonymous = { name: "Fazer user", handle: null, avatar: null };
    expect(publicSenderFromRow(row({ senderIsPrivate: true }))).toEqual(anonymous);
    expect(publicSenderFromRow(row({ senderDisplayName: null }))).toEqual(anonymous);
    expect(publicSenderFromRow(row({ senderDisplayName: "   " }))).toEqual({ name: "Fazer user", handle: "vas_dev", avatar: "/ai-avatars/nova-ai.svg" });
  });

  it("passes through a trimmed name, a handle without @, and a preset avatar path", () => {
    expect(publicSenderFromRow(row({ senderDisplayName: "  Vas D  ", senderUsername: "@vas_dev" }))).toEqual({
      name: "Vas D",
      handle: "vas_dev",
      avatar: "/ai-avatars/nova-ai.svg",
    });
    expect(publicSenderFromRow(row({ senderUsername: null })).handle).toBeNull();
  });

  it("sanitizes any non-preset avatar URL to null", () => {
    for (const avatarUrl of [
      "https://pbs.twimg.com/photo.jpg",
      "/ai-avatars/nova-ai.png",
      "/ai-avatars/../secret.svg",
      "ai-avatars/nova-ai.svg",
      "javascript:alert(1)",
      "",
    ]) {
      expect(publicSenderFromRow(row({ senderAvatarUrl: avatarUrl })).avatar, avatarUrl).toBeNull();
    }
  });
});

describe("public x-profile payload safety", () => {
  it("never selects or exposes memos, deposit ids, or internal secrets", () => {
    for (const forbidden of [
      "sender_user_id",
      "escrowDepositId",
      "escrow_deposit_id",
      "claimTokenHash",
      "requestFingerprint",
      "escrowSalt",
      "claimSignature",
      "circleTxId",
      "txHash",
    ]) {
      expect(libSrc, `lib must not expose ${forbidden}`).not.toContain(forbidden);
    }
  });

  it("uses the sender's user id only inside the profiles join, never in the returned item", () => {
    expect(libSrc).toContain("eq(profiles.userId, payments.senderUserId)");
    const itemShape = libSrc.slice(libSrc.indexOf("pendingRows.map"));
    expect(itemShape).not.toContain("senderUserId");
    expect(itemShape).not.toContain("sender_user_id");
  });

  it("never selects the password hash or exposes any lock hint in the item shape", () => {
    expect(libSrc).not.toContain("claimPasswordHash");
    expect(libSrc).not.toContain("isPasswordLocked");
    const itemShape = libSrc.slice(libSrc.indexOf("pendingRows.map"));
    expect(itemShape).not.toContain("hash:");
    expect(itemShape).not.toContain("amount_units");
    expect(itemShape).not.toContain("fee_units");
  });

  it("matches pending escrows by the numeric recipient account ID, never the handle", () => {
    expect(libSrc).toContain("eq(payments.recipientAccountId, targetAccountId)");
    expect(libSrc).toContain("const targetAccountId = joined[0]?.accountId ?? xUserId");
    expect(libSrc).not.toContain("recipientHandle");
  });

  it("matches the connected identity by account ID when an xUserId is provided", () => {
    expect(libSrc).toContain('eq(identities.accountId, xUserId)');
    expect(libSrc).toContain("lower(${identities.username}) = ${handle}");
  });

  it("always excludes per-payment private rows and honors the user-level privacy switch", () => {
    expect(libSrc).toContain("eq(payments.isPrivate, false)");
    expect(libSrc).toContain("showPublicPendingOnX === false");
    expect(libSrc).toContain("joined[0]?.showPublicPendingOnX === false");
    expect(libSrc).toContain("userHidesPending");
    // Hidden users collapse to zeroed items, never a partially populated list.
    const hiddenBranch = libSrc.slice(libSrc.indexOf("userHidesPending"));
    expect(hiddenBranch).toContain("pendingCount: pendingItems.length");
  });

  it("gates addresses behind a non-private profile only - not walletPublic", () => {
    // Intentional product behavior: X-linked profiles expose Base/Arc addresses for sender
    // verification unless the owner enables Private Mode. walletPublic must NOT gate this
    // surface - it governs send receipts and the on-Fazer wallet view instead.
    expect(libSrc).toContain("connected && joined[0]?.profileIsPrivate !== true");
    expect(libSrc).not.toContain("addressesPublic = connected && joined[0]?.walletPublic");
    expect(libSrc).toContain("addresses: addressesPublic ? { baseMainnet, arcTestnet } : { baseMainnet: null, arcTestnet: null }");
  });
});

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

/** Results are consumed in .select() call order: the joined identity+settings+profiles+wallets read, then pending rows. */
function fakeDb(batches: unknown[][]) {
  let used = 0;
  const db = {
    select: () => {
      const rows = batches[used] ?? [];
      used += 1;
      return queryRows(rows);
    },
  };
  return { db: db as unknown as Database, selectCount: () => used };
}

const pendingRow = {
  tokenSymbol: "USDC",
  tokenDecimals: 6,
  amountUnits: 1_200_000n,
  feeUnits: 200_000n,
  createdAt: new Date("2026-12-12T10:00:00.000Z"),
  expiresAt: new Date("2026-12-18T10:00:00.000Z"),
  senderDisplayName: "Vas",
  senderUsername: "vas_dev",
  senderAvatarUrl: "/ai-avatars/nova-ai.svg",
  senderIsPrivate: false,
};

describe("getXProfilePublic behavior", () => {
  it("unlinked profile without an xUserId never queries payments - no recycled-handle fallback", async () => {
    const { db, selectCount } = fakeDb([[]]);
    const res = await getXProfilePublic(db, "jesse");
    expect(res.connected).toBe(false);
    expect(res.pendingCount).toBe(0);
    expect(res.pendingItems).toEqual([]);
    expect(selectCount()).toBe(1);
  });

  it("unlinked profile with an xUserId matches recipientAccountId and returns net receive", async () => {
    const { db, selectCount } = fakeDb([[], [pendingRow]]);
    const res = await getXProfilePublic(db, "jesse", { xUserId: "44196397" });
    expect(res.connected).toBe(false);
    expect(res.pendingCount).toBe(1);
    expect(selectCount()).toBe(2);
    const item = res.pendingItems[0];
    expect(item?.amount).toBe("1");
    expect(item?.createdAt).toBe("2026-12-12T10:00:00.000Z");
    expect(item?.sender).toEqual({ name: "Vas", handle: "vas_dev", avatar: "/ai-avatars/nova-ai.svg" });
    expect(JSON.stringify(item)).not.toContain("Password");
    expect(Object.keys(item ?? {}).sort()).toEqual(["amount", "createdAt", "expiresAt", "name", "networkMode", "sender", "symbol"]);
  });

  it("connected non-private user returns addresses even with walletPublic false", async () => {
    const { db } = fakeDb([
      [{ userId: "u1", accountId: "44196397", showPublicPendingOnX: null, profileIsPrivate: false, walletMode: "mainnet", walletChain: "BASE", walletAddress: "0x2dF9C51d9909Faa8b3e33fc1508ea316a1417FF4" }],
      [],
    ]);
    const res = await getXProfilePublic(db, "jesse", { xUserId: "44196397" });
    expect(res.connected).toBe(true);
    expect(res.addresses.baseMainnet).toBe("0x2dF9C51d9909Faa8b3e33fc1508ea316a1417FF4");
  });

  it("connected user with a private profile returns no addresses", async () => {
    const { db } = fakeDb([
      [{ userId: "u1", accountId: "44196397", showPublicPendingOnX: null, profileIsPrivate: true, walletMode: "mainnet", walletChain: "BASE", walletAddress: "0x2dF9C51d9909Faa8b3e33fc1508ea316a1417FF4" }],
      [],
    ]);
    const res = await getXProfilePublic(db, "jesse");
    expect(res.connected).toBe(true);
    expect(res.addresses).toEqual({ baseMainnet: null, arcTestnet: null });
  });

  it("connected user with a public profile returns addresses", async () => {
    const { db } = fakeDb([
      [{ userId: "u1", accountId: "44196397", showPublicPendingOnX: true, profileIsPrivate: false, walletMode: "mainnet", walletChain: "BASE", walletAddress: "0x2dF9C51d9909Faa8b3e33fc1508ea316a1417FF4" }],
      [],
    ]);
    const res = await getXProfilePublic(db, "jesse");
    expect(res.connected).toBe(true);
    expect(res.addresses.baseMainnet).toBe("0x2dF9C51d9909Faa8b3e33fc1508ea316a1417FF4");
  });

  it("a recipient who switched off public pending collapses to isPrivate with zeroed items", async () => {
    const { db } = fakeDb([
      [{ userId: "u1", accountId: "44196397", showPublicPendingOnX: false, profileIsPrivate: false, walletMode: null, walletChain: null, walletAddress: null }],
      [pendingRow],
    ]);
    const res = await getXProfilePublic(db, "jesse");
    expect(res.isPrivate).toBe(true);
    expect(res.pendingCount).toBe(0);
    expect(res.pendingItems).toEqual([]);
  });

  it("recycled ambiguous handle without xUserId returns not connected and zero addresses (#127)", async () => {
    const { db } = fakeDb([
      [
        { userId: "u1", accountId: "111", showPublicPendingOnX: true, profileIsPrivate: false, walletMode: "mainnet", walletChain: "BASE", walletAddress: "0x2dF9C51d9909Faa8b3e33fc1508ea316a1417FF4" },
        { userId: "u2", accountId: "222", showPublicPendingOnX: true, profileIsPrivate: false, walletMode: "mainnet", walletChain: "BASE", walletAddress: "0x1111111111111111111111111111111111111111" },
      ],
    ]);
    const res = await getXProfilePublic(db, "recycled_handle");
    expect(res.connected).toBe(false);
    expect(res.addresses).toEqual({ baseMainnet: null, arcTestnet: null });
    expect(res.pendingCount).toBe(0);
  });
});

describe("public x-profile route hardening", () => {
  it("rate-limits per IP at 60/min plus a global breaker, and returns the 429 cleanly", () => {
    expect(routeSrc).toContain("clientIp(request.headers)");
    expect(routeSrc).toContain("limitRequest(`public-x-profile:${ip}`, 60, 60 * 1000)");
    expect(routeSrc).toContain("if (limited)");
    expect(routeSrc).toContain('limitRequest("public-x-profile-global", 12_000, 60 * 1000)');
    expect(routeSrc).toContain("if (globalLimited)");
  });

  it("rejects unknown or repeated query params before any database work", () => {
    expect(routeSrc).toContain('new Set(["handle", "xUserId", "networkMode"])');
    expect(routeSrc).toContain('apiError(400, "BAD_REQUEST", "Unexpected query parameter")');
    expect(routeSrc.indexOf("Unexpected query parameter")).toBeLessThan(routeSrc.indexOf("getXProfilePublic(db()"));
  });

  it("rejects invalid handles and user IDs with 400 before any database work", () => {
    expect(routeSrc).toContain('apiError(400, "BAD_REQUEST", "Invalid X handle")');
    expect(routeSrc).toContain('apiError(400, "BAD_REQUEST", "Invalid X user ID")');
    const rateLimitIdx = routeSrc.indexOf("limitRequest(`public-x-profile");
    const validateIdx = routeSrc.indexOf("normalizeXHandle(url.searchParams");
    const queryIdx = routeSrc.indexOf("getXProfilePublic(db(), handle, { xUserId, networkMode })");
    expect(validateIdx).toBeGreaterThan(rateLimitIdx);
    expect(queryIdx).toBeGreaterThan(validateIdx);
  });

  it("resolves unlinked handles to a user ID only when waiting escrow exists", () => {
    expect(routeSrc).toContain("hasPublicWaitingEscrowForXHandle");
    expect(routeSrc).toContain("cachedLookupAccount");
    // The paid lookup is strictly gated: it only runs for unlinked handles whose first pass
    // found no pending rows AND an indexed existence probe confirmed escrow candidates.
    expect(routeSrc).toContain("!xUserId && !loaded.connected && loaded.pendingCount === 0");
    const probeIdx = routeSrc.indexOf("await hasPublicWaitingEscrowForXHandle(db(), handle, networkMode)");
    const lookupIdx = routeSrc.indexOf('await cachedLookupAccount("x", handle)');
    const requeryIdx = routeSrc.indexOf("xUserId: lookup.user.userId");
    expect(probeIdx).toBeGreaterThan(-1);
    expect(lookupIdx).toBeGreaterThan(probeIdx);
    expect(requeryIdx).toBeGreaterThan(lookupIdx);
    expect(routeSrc).toContain('eq(payments.route, "escrow")');
    expect(routeSrc).toContain("eq(payments.isPrivate, false)");
  });

  it("carries no development dummy override", () => {
    expect(routeSrc).not.toContain("0x_zax");
    expect(routeSrc).not.toContain("NODE_ENV");
  });

  it("serves through the shared cache and sets a CDN TTL", () => {
    expect(routeSrc).toContain("getCachedXProfilePublic({ networkMode, handle, xUserId }");
    expect(routeSrc).toContain('"cache-control": "public, max-age=15, s-maxage=60, stale-while-revalidate=300"');
    expect(routeSrc).not.toContain("console.log");
    expect(routeSrc).not.toContain("console.info");
    expect(routeSrc).not.toContain("log.info");
    // errors are still observable: guarded() logs failures, the 429 path warns at most once a minute.
    expect(routeSrc).toContain('guarded("public-x-profile"');
    expect(routeSrc).toContain("log.warn");
  });

  it("never makes live RPC calls", () => {
    for (const rpc of ["viem", "createPublicClient", "readContract", "getBalance("]) {
      expect(libSrc).not.toContain(rpc);
      expect(routeSrc).not.toContain(rpc);
    }
  });
});

describe("networkMode isolation", () => {
  const src = libSrc;
  const route = routeSrc;

  it("scopes pending escrows to the requested network mode", () => {
    expect(src).toContain('opts?.networkMode === "testnet" ? "testnet" : "mainnet"');
    expect(src).toContain("eq(payments.networkMode, mode)");
    expect(src).toContain('networkMode: "mainnet" | "testnet";');
  });

  it("accepts only mainnet|testnet and threads the mode into both reads", () => {
    expect(route).toContain('new Set(["handle", "xUserId", "networkMode"])');
    expect(route).toContain('"Invalid networkMode"');
    expect(route).toContain("getXProfilePublic(db(), handle, { xUserId, networkMode })");
    expect(route).toContain("hasPublicWaitingEscrowForXHandle(db(), handle, networkMode)");
    expect(route).toContain("eq(payments.networkMode, networkMode)");
  });
});

describe("pending payments cap and hasMore", () => {
  const row = (createdAt: string) => ({ ...pendingRow, createdAt: new Date(createdAt) });

  it("caps the public list at 10 with a single probe row - no COUNT(*)", () => {
    expect(libSrc).toContain("MAX_PUBLIC_PENDING_PAYMENTS = 10");
    expect(libSrc).toContain(".limit(MAX_PUBLIC_PENDING_PAYMENTS + 1)");
    expect(libSrc).not.toMatch(/count\(\*|COUNT\(\*\)/i);
    expect(libSrc).toContain("pendingRows.slice(0, MAX_PUBLIC_PENDING_PAYMENTS)");
  });

  it("orders deterministically by (created_at DESC, id DESC)", () => {
    expect(libSrc).toContain(".orderBy(desc(payments.createdAt), desc(payments.id))");
  });

  it("returns hasMore false and the exact count display at 10 rows", async () => {
    const rows = Array.from({ length: 10 }, (_, i) => row(`2026-12-12T10:${String(i).padStart(2, "0")}:00.000Z`));
    const { db } = fakeDb([[], rows]);
    const res = await getXProfilePublic(db, "jesse", { xUserId: "44196397" });
    expect(res.hasMore).toBe(false);
    expect(res.pendingCount).toBe(10);
    expect(res.pendingCountDisplay).toBe("10");
    expect(res.pendingItems).toHaveLength(10);
  });

  it("returns hasMore true, 10+ display, and exactly 10 items at 11 rows", async () => {
    const rows = Array.from({ length: 11 }, (_, i) => row(`2026-12-12T10:${String(i).padStart(2, "0")}:00.000Z`));
    const { db } = fakeDb([[], rows]);
    const res = await getXProfilePublic(db, "jesse", { xUserId: "44196397" });
    expect(res.hasMore).toBe(true);
    expect(res.pendingCount).toBe(10);
    expect(res.pendingCountDisplay).toBe("10+");
    expect(res.pendingItems).toHaveLength(10);
  });

  it("a recipient who hides pending reports zeroed display without hasMore", async () => {
    const { db } = fakeDb([
      [{ userId: "u1", accountId: "44196397", showPublicPendingOnX: false, profileIsPrivate: false, walletMode: null, walletChain: null, walletAddress: null }],
      [pendingRow],
    ]);
    const res = await getXProfilePublic(db, "jesse");
    expect(res.hasMore).toBe(false);
    expect(res.pendingCountDisplay).toBe("0");
  });
});
