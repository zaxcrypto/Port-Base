import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { claimSessions, farcasterSignIns, users, xOauthFlows } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import { EXPIRED_KEPT_MS, pruneExpired } from "./prune";

describeDb("pruneExpired", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    t = await freshDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });

  const now = new Date("2026-10-21T12:00:00.000Z");
  const longGone = new Date(now.getTime() - EXPIRED_KEPT_MS - 1);
  const justExpired = new Date(now.getTime() - 60_000);
  const hash = () => randomBytes(32).toString("hex");

  it("deletes sign-ins and claim sessions a day past their expiry, and keeps the rest", async () => {
    const userId = randomUUID();
    await t.db.insert(users).values({ id: userId, name: "T", email: `${userId}@example.com` });
    for (const expiresAt of [longGone, justExpired]) {
      await t.db.insert(farcasterSignIns).values({ cookieHash: hash(), nonce: "a".repeat(32), channelToken: "c", returnPath: "/claim", expiresAt });
      await t.db.insert(farcasterSignIns).values({ cookieHash: hash(), nonce: "a".repeat(32), channelToken: "c", purpose: "link", userId, expiresAt });
      await t.db.insert(xOauthFlows).values({ cookieHash: hash(), state: "s", codeVerifier: "v", purpose: "link", userId, expiresAt });
      await t.db.insert(claimSessions).values({ tokenHash: hash(), accountId: "12", username: "jack", expiresAt });
    }

    expect(await pruneExpired(t.db, now)).toEqual({
      signIns: 3,
      claimSessions: 1,
      expiredChatMessages: 0,
      expiredCalls: 0,
      purgedSignals: 0,
    });
    expect(await t.db.select().from(farcasterSignIns)).toHaveLength(2);
    expect(await t.db.select().from(xOauthFlows)).toHaveLength(1);
    expect(await t.db.select().from(claimSessions)).toHaveLength(1);
    expect(await pruneExpired(t.db, now)).toEqual({
      signIns: 0,
      claimSessions: 0,
      expiredChatMessages: 0,
      expiredCalls: 0,
      purgedSignals: 0,
    });
  });
});
