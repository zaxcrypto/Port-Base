import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/profiles", () => ({
  getPublicProfileByUsername: vi.fn(),
}));
vi.mock("@/lib/cdp", () => ({
  getBaseMainnetClient: vi.fn(),
}));

import { getBaseMainnetClient } from "@/lib/cdp";
import { getPublicProfileByUsername } from "@/lib/profiles";
import { escrowTokenAllowed, resetEscrowTokenCache } from "./escrow-allowlist";
import { publicWalletFor } from "./public-wallet";
import type { Database } from "@/db/client";

const mockedProfile = vi.mocked(getPublicProfileByUsername);
const mockedClient = vi.mocked(getBaseMainnetClient);

// A drizzle-shaped stub whose every select().from().where().limit() resolves to the given rows.
const fakeDb = (rows: unknown[] = []) =>
  ({
    select: () => ({ from: () => ({ where: () => ({ limit: () => Promise.resolve(rows) }) }) }),
    selectDistinct: () => ({ from: () => ({ where: () => ({ limit: () => Promise.resolve(rows) }) }) }),
  }) as unknown as Database;

const OWNER = "user-owner";
const profileRow = (over: Partial<{ userId: string; isPrivate: boolean; walletPublic: boolean }> = {}) => ({
  userId: over.userId ?? OWNER,
  username: "alice",
  isPrivate: over.isPrivate ?? false,
  walletPublic: over.walletPublic ?? false,
});

describe("M-5 wallet visibility gate", () => {
  beforeEach(() => vi.clearAllMocks());

  it("hides the wallet from other viewers by default (403 private)", async () => {
    mockedProfile.mockResolvedValueOnce(profileRow() as never);
    const res = await publicWalletFor(fakeDb(), { username: "alice", viewerId: "someone-else" });
    expect(res.status).toBe("private");
  });

  it("hides the wallet even when walletPublic is on but the account is private", async () => {
    mockedProfile.mockResolvedValueOnce(profileRow({ walletPublic: true, isPrivate: true }) as never);
    const res = await publicWalletFor(fakeDb(), { username: "alice", viewerId: "someone-else" });
    expect(res.status).toBe("private");
  });

  it("returns not_found for an unknown username", async () => {
    mockedProfile.mockResolvedValueOnce(null as never);
    const res = await publicWalletFor(fakeDb(), { username: "ghost", viewerId: "someone-else" });
    expect(res.status).toBe("not_found");
  });
});

describe("M-5 wiring pins", () => {
  const read = (p: string) => readFileSync(resolve(__dirname, p), "utf8");

  it("maps the gate to a 403 PRIVATE API error in the route", () => {
    const route = read("../app/api/users/[username]/wallet/route.ts");
    expect(route).toContain('"PRIVATE"');
    expect(route).toContain("403");
  });

  it("keeps the owner exemption and walletPublic check in one predicate", () => {
    const src = read("./public-wallet.ts");
    expect(src).toContain("!profile.walletPublic");
    expect(src).toContain("profile.isPrivate");
    expect(src).toContain("profile.userId !== p.viewerId");
  });

  it("persists the flag through profiles.setWalletPublic and the privacy schema", () => {
    expect(read("./profiles.ts")).toContain("setWalletPublic");
    expect(read("./api/contract.ts")).toContain("walletPublic: z.boolean().optional()");
    expect(read("./api/contract.ts")).toContain('type: z.literal("wallet_privacy")');
  });

  it("exposes walletPublic on profile summaries and me responses", () => {
    expect(read("./api/contract.ts")).toContain("walletPublic: z.boolean()");
    expect(read("./session.ts")).toContain("walletPublic?: boolean");
  });
});

describe("escrowTokenAllowed guard (Part A)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetEscrowTokenCache();
  });

  const read = vi.fn();
  const client = { readContract: read };

  it("returns the on-chain value and caches it for five minutes", async () => {
    mockedClient.mockReturnValue(client as never);
    read.mockResolvedValue(true);
    const escrow = "0x00000000000000000000000000000000000000aa" as const;
    const token = "0x00000000000000000000000000000000000000bb" as const;
    expect(await escrowTokenAllowed(escrow, token)).toBe(true);
    expect(await escrowTokenAllowed(escrow, token)).toBe(true);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("reports false for a token the escrow owner has not enabled", async () => {
    mockedClient.mockReturnValue(client as never);
    read.mockResolvedValue(false);
    expect(
      await escrowTokenAllowed(
        "0x00000000000000000000000000000000000000aa",
        "0x00000000000000000000000000000000000000cc",
      ),
    ).toBe(false);
  });

  it("createPayment fails closed before reserving when the token is not allowed", () => {
    const src = readFileSync(resolve(__dirname, "./payments.ts"), "utf8");
    // The escrow-bound path reads FazerMultiEscrow.isTokenAllowed (injectable for tests,
    // onchain-cached in production) before reserving - a deposit the contract would revert
    // is refused offchain instead.
    expect(src).toContain("deps.escrowTokenAllowed ?? escrowTokenAllowedOnchain");
    expect(src).toContain("allowlistRead(deps.escrow, asset.tokenAddress)");
    expect(src).toContain('"escrow_token_not_allowed"');
    expect(src).toContain('"escrow_token_check_failed"');
    const errors = readFileSync(resolve(__dirname, "./send-errors.ts"), "utf8");
    expect(errors).toContain("can't be sent to an unlinked account yet");
  });
});
