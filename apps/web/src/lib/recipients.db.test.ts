import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { identities, users, wallets } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import { findDotsRecipient, linkedAccountProfile, telegramIdentitiesByUsername } from "./recipients";

describeDb("findDotsRecipient", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    t = await freshDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });

  async function user(opts: { xUserId?: string; fid?: string; wallet?: boolean }) {
    const id = randomUUID();
    await t.db.insert(users).values({ id, name: "T", email: `${id}@example.com` });
    if (opts.xUserId) await t.db.insert(identities).values({ userId: id, platform: "x", accountId: opts.xUserId, username: "u" });
    if (opts.fid) await t.db.insert(identities).values({ userId: id, platform: "farcaster", accountId: opts.fid, username: "u" });
    const address = `0x${randomUUID().replaceAll("-", "").padEnd(40, "0")}`;
    if (opts.wallet) await t.db.insert(wallets).values({ userId: id, circleWalletId: randomUUID(), circleIdempotencyKey: randomUUID(), address });
    return { id, address };
  }

  it("finds a user with a linked X account and a wallet", async () => {
    const u = await user({ xUserId: "9001", wallet: true });
    expect(await findDotsRecipient(t.db, "x", "9001")).toEqual({ userId: u.id, walletAddress: u.address });
  });

  it("is null when nobody linked that X account", async () => {
    expect(await findDotsRecipient(t.db, "x", "9002")).toBeNull();
  });

  it("is null when the X account is linked but the user has no wallet yet, so the payment escrows", async () => {
    await user({ xUserId: "9003", wallet: false });
    expect(await findDotsRecipient(t.db, "x", "9003")).toBeNull();
  });

  it("ignores an unlinked X account", async () => {
    const u = await user({ xUserId: "9004", wallet: true });
    await t.db.update(identities).set({ unlinkedAt: new Date() }).where(eq(identities.userId, u.id));
    expect(await findDotsRecipient(t.db, "x", "9004")).toBeNull();
  });

  it("finds a user with a linked Farcaster account and a wallet, and not once it is unlinked", async () => {
    const u = await user({ fid: "424242", wallet: true });
    expect(await findDotsRecipient(t.db, "farcaster", "424242")).toEqual({ userId: u.id, walletAddress: u.address });
    await t.db.update(identities).set({ unlinkedAt: new Date() }).where(eq(identities.userId, u.id));
    expect(await findDotsRecipient(t.db, "farcaster", "424242")).toBeNull();
  });

  it("never reads an X user ID as a Farcaster FID with the same digits, or the other way round", async () => {
    const onX = await user({ xUserId: "9100", wallet: true });
    const onFarcaster = await user({ fid: "9100", wallet: true });
    expect(await findDotsRecipient(t.db, "x", "9100")).toEqual({ userId: onX.id, walletAddress: onX.address });
    expect(await findDotsRecipient(t.db, "farcaster", "9100")).toEqual({ userId: onFarcaster.id, walletAddress: onFarcaster.address });
    await user({ xUserId: "9101", wallet: true });
    expect(await findDotsRecipient(t.db, "farcaster", "9101")).toBeNull();
  });
});

describeDb("linkedAccountProfile", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    t = await freshDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });

  async function link(platform: "telegram" | "x", accountId: string, username: string) {
    const id = randomUUID();
    await t.db.insert(users).values({ id, name: "T", email: `${id}@example.com` });
    await t.db.insert(identities).values({ userId: id, platform, accountId, username });
    return id;
  }

  it("describes a linked Telegram account by the username it had when linked, with no photo", async () => {
    await link("telegram", "5513112588", "bea");
    expect(await linkedAccountProfile(t.db, "telegram", "5513112588")).toEqual({
      handle: "bea",
      userId: "5513112588",
      name: "bea",
      avatarUrl: null,
    });
  });

  it("is null when nobody linked that ID, or once it is unlinked", async () => {
    expect(await linkedAccountProfile(t.db, "telegram", "5513112589")).toBeNull();
    const userId = await link("telegram", "5513112590", "5513112590");
    await t.db.update(identities).set({ unlinkedAt: new Date() }).where(eq(identities.userId, userId));
    expect(await linkedAccountProfile(t.db, "telegram", "5513112590")).toBeNull();
  });

  it("never reads another platform's link with the same digits", async () => {
    await link("x", "5513112591", "jack");
    expect(await linkedAccountProfile(t.db, "telegram", "5513112591")).toBeNull();
  });
});

describeDb("telegramIdentitiesByUsername", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    t = await freshDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });

  async function link(accountId: string, username: string, unlinked = false) {
    const id = randomUUID();
    await t.db.insert(users).values({ id, name: "T", email: `${id}@example.com` });
    await t.db
      .insert(identities)
      .values({ userId: id, platform: "telegram", accountId, username, ...(unlinked ? { unlinkedAt: new Date() } : {}) });
  }

  it("finds the one active identity holding a username, matching case-insensitively", async () => {
    await link("5513112588", "Bea");
    expect(await telegramIdentitiesByUsername(t.db, "bea")).toEqual([{ accountId: "5513112588", username: "Bea" }]);
  });

  it("returns everyone when a username is ambiguous, and nobody unlinked or on another platform", async () => {
    await link("5513112591", "carol1");
    await link("5513112592", "carol1");
    await link("5513112593", "dora2", true);
    const ids = (await telegramIdentitiesByUsername(t.db, "carol1")).map((r) => r.accountId).sort();
    expect(ids).toEqual(["5513112591", "5513112592"]);
    expect(await telegramIdentitiesByUsername(t.db, "dora2")).toEqual([]);
    expect(await telegramIdentitiesByUsername(t.db, "nobody99")).toEqual([]);
  });
});
