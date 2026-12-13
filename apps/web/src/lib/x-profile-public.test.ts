import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeXHandle, publicSenderFromRow, unitsToDecimalString } from "./x-profile-public";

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

  it("only ever length-checks the password hash into a boolean, never returning it", () => {
    const itemShape = libSrc.slice(libSrc.indexOf("pendingRows.map"));
    expect(itemShape).toContain("isPasswordLocked: typeof row.claimPasswordHash");
    expect(itemShape).not.toContain("hash:");
    expect(itemShape).not.toContain("amount_units");
  });

  it("always excludes per-payment private rows and honors the user-level privacy switch", () => {
    expect(libSrc).toContain("eq(payments.isPrivate, false)");
    expect(libSrc).toContain("showPublicPendingOnX === false");
    expect(libSrc).toContain("userHidesPending");
    // Hidden users collapse to zeroed items, never a partially populated list.
    const hiddenBranch = libSrc.slice(libSrc.indexOf("userHidesPending"));
    expect(hiddenBranch).toContain("pendingCount: userHidesPending ? 0 : pendingItems.length");
  });

  it("never returns addresses for unconnected handles", () => {
    expect(libSrc).toContain("addresses: connected ? { baseMainnet, arcTestnet } : { baseMainnet: null, arcTestnet: null }");
  });
});

describe("public x-profile route hardening", () => {
  it("rate-limits per IP at 30/min and returns the 429 cleanly", () => {
    expect(routeSrc).toContain("clientIp(request.headers)");
    expect(routeSrc).toContain("limitRequest(`public-x-profile:${ip}`, 30, 60 * 1000)");
    expect(routeSrc).toContain("if (limited)");
  });

  it("rejects invalid handles with 400 before any database work", () => {
    expect(routeSrc).toContain('apiError(400, "BAD_REQUEST", "Invalid X handle")');
    const rateLimitIdx = routeSrc.indexOf("limitRequest(`public-x-profile");
    const validateIdx = routeSrc.indexOf("normalizeXHandle(new URL");
    const queryIdx = routeSrc.indexOf("getXProfilePublic(db(), handle)");
    expect(validateIdx).toBeGreaterThan(rateLimitIdx);
    expect(queryIdx).toBeGreaterThan(validateIdx);
  });

  it("sets CDN cache headers and never console-logs on normal hits", () => {
    expect(routeSrc).toContain('"cache-control": "public, s-maxage=60, stale-while-revalidate=120"');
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
