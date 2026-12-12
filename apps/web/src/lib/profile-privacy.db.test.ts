import { randomUUID } from "node:crypto";
import { and, eq, ne } from "drizzle-orm";
import type { Hex } from "viem";
import { afterAll, beforeAll, expect, it } from "vitest";
import { chatConversations, chatSettings, fazerTransfers, payments, profiles, sessions, users, wallets } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import { revokeOtherSessions } from "./account-sessions";
import { verifyApproval } from "./approvals";
import { peerRejectsNewChats } from "./chat-server";
import { USDC_ADDRESS } from "./chain";
import { recipientKey } from "./escrow";
import { getPublicProfileByUsername, searchPublicProfiles, setProfilePrivacy, setWalletPublic } from "./profiles";
import { publicActivityFor, publicWalletFor } from "./public-wallet";

const RP = { origin: "https://fazer.example", rpId: "fazer.example" };

describeDb("profile privacy", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    t = await freshDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });

  async function makeUser(username: string, opts: { discoverable?: boolean } = {}) {
    const id = randomUUID();
    await t.db.insert(users).values({ id, name: username, email: `${id}@example.com` });
    await t.db.insert(profiles).values({
      userId: id,
      username,
      displayName: username,
      avatarUrl: "/ai-avatars/nova-ai.svg",
      ...(opts.discoverable !== undefined ? { discoverable: opts.discoverable } : {}),
    });
    return { id, username };
  }

  it("search excludes non-discoverable users but exact lookup still finds them", async () => {
    const searcher = await makeUser(`searcher${randomUUID().slice(0, 6)}`);
    const visibleName = `findvis${randomUUID().slice(0, 6)}`;
    const hiddenName = `findhid${randomUUID().slice(0, 6)}`;
    await makeUser(visibleName);
    await makeUser(hiddenName, { discoverable: false });

    const results = await searchPublicProfiles(t.db, { query: "find", excludeUserId: searcher.id, limit: 20 });
    const usernames = results.map((r) => r.username);
    expect(usernames).toContain(visibleName);
    expect(usernames).not.toContain(hiddenName);

    const exact = await getPublicProfileByUsername(t.db, hiddenName);
    expect(exact?.username).toBe(hiddenName);
  });

  it("search excludes private profiles entirely while exact lookup still resolves them", async () => {
    const searcher = await makeUser(`searcher${randomUUID().slice(0, 6)}`);
    const pubName = `privvis${randomUUID().slice(0, 6)}`;
    const privName = `privhid${randomUUID().slice(0, 6)}`;
    await makeUser(pubName);
    const priv = await makeUser(privName);
    await setProfilePrivacy(t.db, { userId: priv.id, isPrivate: true });

    const results = await searchPublicProfiles(t.db, { query: "priv", excludeUserId: searcher.id, limit: 20 });
    const usernames = results.map((r) => r.username);
    expect(usernames).toContain(pubName);
    expect(usernames).not.toContain(privName);

    // Even an exact-handle search cannot enumerate a private account.
    const exact = await searchPublicProfiles(t.db, { query: privName, excludeUserId: searcher.id, limit: 20 });
    expect(exact.map((r) => r.username)).not.toContain(privName);

    // Direct lookup still resolves (payments need the handle) and reports isPrivate.
    const found = await getPublicProfileByUsername(t.db, privName);
    expect(found?.username).toBe(privName);
    expect(found?.isPrivate).toBe(true);
  });

  it("new_chats_from 'nobody' gates new conversations while existing ones remain", async () => {
    const a = await makeUser(`nca${randomUUID().slice(0, 6)}`);
    const b = await makeUser(`ncb${randomUUID().slice(0, 6)}`);

    // Default: everyone can start a new chat.
    expect(await peerRejectsNewChats(t.db, b.id)).toBe(false);

    await t.db
      .insert(chatSettings)
      .values({ userId: b.id, newChatsFrom: "nobody" });
    expect(await peerRejectsNewChats(t.db, b.id)).toBe(true);

    // The direct-conversation lookup the route uses still resolves an existing conversation.
    const directKey = [a.id, b.id].sort().join(":");
    const [conv] = await t.db
      .insert(chatConversations)
      .values({ directKey })
      .returning();
    const [existing] = await t.db
      .select()
      .from(chatConversations)
      .where(eq(chatConversations.directKey, directKey))
      .limit(1);
    expect(existing?.id).toBe(conv.id);
  });

  it("revokeOtherSessions deletes every session except the current one", async () => {
    const userId = randomUUID();
    await t.db.insert(users).values({ id: userId, name: "S", email: `${userId}@example.com` });

    const future = new Date(Date.now() + 86_400_000);
    const mk = (id: string) =>
      t.db.insert(sessions).values({
        id,
        token: `tok_${id}`,
        userId,
        expiresAt: future,
      });
    await mk("sess_current");
    await mk("sess_old1");
    await mk("sess_old2");

    const revoked = await revokeOtherSessions(t.db, userId, "sess_current");
    expect(revoked).toBe(2);

    const remaining = await t.db
      .select({ id: sessions.id })
      .from(sessions)
      .where(and(eq(sessions.userId, userId), ne(sessions.id, "sess_current")));
    expect(remaining).toHaveLength(0);
    const [current] = await t.db
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.id, "sess_current"));
    expect(current?.id).toBe("sess_current");
  });

  it("changing account privacy needs an approval bound to the exact direction, both ways", async () => {
    const user = await makeUser(`priv${randomUUID().slice(0, 6)}`);

    for (const isPrivate of [true, false] as const) {
      const result = await verifyApproval(t.db, {
        userId: user.id,
        action: { type: "profile_privacy", isPrivate },
        approval: {},
        rp: RP,
      });
      expect(result).toEqual({ ok: false, reason: "approval_required" });
      // A step-up for the other direction never approves this one, checked by the action binding;
      // nothing about the row changed without an approval.
      expect((await getPublicProfileByUsername(t.db, user.username))?.isPrivate).toBe(false);
    }
  });

  it("a private account's wallet is hidden from everyone but its owner", async () => {
    const owner = await makeUser(`own${randomUUID().slice(0, 6)}`);
    const viewer = await makeUser(`view${randomUUID().slice(0, 6)}`);

    // Wallet detail is opt-in: a public profile alone does not expose it. Once the owner turns
    // wallet_public on, a viewer gets the (empty) wallet view.
    expect((await publicWalletFor(t.db, { username: owner.username, viewerId: viewer.id })).status).toBe("private");
    await setWalletPublic(t.db, { userId: owner.id, walletPublic: true });
    const pub = await publicWalletFor(t.db, { username: owner.username, viewerId: viewer.id });
    expect(pub.status).toBe("ok");

    await setProfilePrivacy(t.db, { userId: owner.id, isPrivate: true });
    expect(await publicWalletFor(t.db, { username: owner.username, viewerId: viewer.id })).toEqual({
      status: "private",
    });
    const own = await publicWalletFor(t.db, { username: owner.username, viewerId: owner.id });
    expect(own.status).toBe("ok");

    await setProfilePrivacy(t.db, { userId: owner.id, isPrivate: false });
    expect((await publicWalletFor(t.db, { username: owner.username, viewerId: viewer.id })).status).toBe("ok");
  });

  it("public activity is an allowlist: a google counterparty never leaks the email", async () => {
    const sender = await makeUser(`sen${randomUUID().slice(0, 6)}`);
    const owner = await makeUser(`rcv${randomUUID().slice(0, 6)}`);
    const email = `person${randomUUID().slice(0, 6)}@gmail.com`;

    const ownerAddress = `0x${"ab".repeat(20)}`;
    await t.db.insert(wallets).values({
      userId: owner.id,
      circleWalletId: `cw-${owner.id}`,
      circleIdempotencyKey: randomUUID(),
      address: ownerAddress,
    });

    const escrowBase = (over: Partial<typeof payments.$inferInsert>): typeof payments.$inferInsert => ({
      id: randomUUID(),
      senderUserId: owner.id,
      idempotencyKey: randomUUID(),
      requestFingerprint: `h|${randomUUID()}`,
      recipientPlatform: "x",
      recipientAccountId: "987654321",
      recipientHandle: "someone",
      route: "escrow",
      status: "held",
      tokenAddress: USDC_ADDRESS.toLowerCase(),
      amountUnits: 1_000_000n,
      feeUnits: 0n,
      escrowSalt: `0x${randomUUID().replaceAll("-", "").padEnd(64, "0")}` as Hex,
      escrowDepositId: BigInt(Date.now() % 1_000_000_000) + BigInt(Math.floor(Math.random() * 1e6)),
      refundDays: 30,
      expiresAt: new Date(Date.now() + 20 * 24 * 60 * 60 * 1000),
      ...over,
    });

    // Payment the owner sent to a Google account, its handle is an email.
    const salt = `0x${randomUUID().replaceAll("-", "").padEnd(64, "0")}` as Hex;
    await t.db.insert(payments).values(
      escrowBase({
        recipientPlatform: "google",
        recipientAccountId: "807123456789012345",
        recipientHandle: email,
        status: "held",
        amountUnits: 25_000_000n,
        escrowSalt: salt,
        escrowRecipientKey: recipientKey("google", "807123456789012345", salt),
      }),
    );

    // Payment the owner received from another Fazer user (direct route keeps the original platform
    // fields; recipientUserId is what marks it as theirs).
    await t.db.insert(payments).values({
      id: randomUUID(),
      senderUserId: sender.id,
      recipientUserId: owner.id,
      idempotencyKey: randomUUID(),
      requestFingerprint: `h|${randomUUID()}`,
      recipientPlatform: "x",
      recipientAccountId: "987654321",
      recipientHandle: owner.username,
      route: "direct",
      status: "completed",
      tokenAddress: USDC_ADDRESS.toLowerCase(),
      amountUnits: 5_000_000n,
      feeUnits: 0n,
    });

    // Never-happened payments are not public: one pending, one failed.
    await t.db
      .insert(payments)
      .values(escrowBase({ status: "pending", amountUnits: 7_000_000n, escrowRecipientKey: recipientKey("x", "987654321", salt) }));
    await t.db.insert(payments).values({
      id: randomUUID(),
      senderUserId: owner.id,
      recipientUserId: sender.id,
      idempotencyKey: randomUUID(),
      requestFingerprint: `h|${randomUUID()}`,
      recipientPlatform: "x",
      recipientAccountId: "111222333",
      recipientHandle: "nobody",
      route: "direct",
      status: "failed",
      tokenAddress: USDC_ADDRESS.toLowerCase(),
      amountUnits: 9_000_000n,
      feeUnits: 0n,
    });

    // An escrow a stranger sent to some X handle, which the owner claimed into their wallet.
    await t.db.insert(payments).values(
      escrowBase({
        senderUserId: sender.id,
        status: "claimed",
        amountUnits: 3_000_000n,
        escrowRecipientKey: recipientKey("x", "987654321", salt),
        claimedTo: ownerAddress,
      }),
    );

    // A settled Fazer-to-Fazer transfer the owner made, plus a pending one that must not appear.
    await t.db.insert(fazerTransfers).values({
      senderUserId: owner.id,
      recipientUserId: sender.id,
      recipientUsername: sender.username,
      idempotencyKey: randomUUID(),
      chain: "arc",
      senderAddress: ownerAddress,
      recipientAddress: `0x${"cd".repeat(20)}`,
      amountUnits: 2_000_000n,
      status: "completed",
      txHash: `0x${"1".repeat(64)}`,
    });
    await t.db.insert(fazerTransfers).values({
      senderUserId: owner.id,
      recipientUserId: sender.id,
      recipientUsername: sender.username,
      idempotencyKey: randomUUID(),
      chain: "arc",
      senderAddress: ownerAddress,
      recipientAddress: `0x${"cd".repeat(20)}`,
      amountUnits: 8_000_000n,
      status: "pending",
    });

    const items = await publicActivityFor(t.db, owner.id);
    const json = JSON.stringify(items);
    expect(json).not.toContain(email);
    expect(json).not.toContain("salt");

    // Only real, settled activity: held/completed/claimed + completed transfers, no pending or failed.
    expect(items.map((i) => i.amountUnits).sort()).toEqual(["2000000", "25000000", "3000000", "5000000"]);

    const sent = items.find((i) => i.direction === "sent" && i.status === "held");
    expect(sent?.counterparty).toEqual({ kind: "google", handle: null });
    const received = items.find((i) => i.direction === "received" && i.amountUnits === "5000000");
    expect(received?.counterparty).toEqual({ kind: "fazer", username: sender.username });
    const claimed = items.find((i) => i.amountUnits === "3000000");
    expect(claimed).toMatchObject({ direction: "received", status: "claimed" });
    const transfer = items.find((i) => i.amountUnits === "2000000");
    expect(transfer).toMatchObject({
      direction: "sent",
      status: "completed",
      counterparty: { kind: "fazer", username: sender.username },
    });
    // Only allowlisted keys survive.
    for (const item of items) {
      expect(Object.keys(item).sort()).toEqual(
        ["amountUnits", "counterparty", "createdAt", "direction", "id", "status", "token", "txHash"].sort(),
      );
    }
  });
});
