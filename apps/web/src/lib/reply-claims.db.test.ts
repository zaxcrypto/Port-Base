import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Address, Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, expect, it } from "vitest";
import { identities, payments, users, xClaimMentions, xMentions } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import { USDC_ADDRESS } from "./chain";
import { recipientKey } from "./escrow";
import { claimToken } from "./payments";
import { ingestClaimMentions, parseReplyAddress, runClaimMentions, runReplyClaims, sendConfirmedClaimReplies, type ReplyClaimDeps, type XPost } from "./reply-claims";

const ESCROW = "0x00000000000000000000000000000000000e5c20" as Address;
const SIGNER = privateKeyToAccount(`0x${"ab".repeat(32)}`);
const SITE = "http://localhost:3000";
const SECRET = "claim-link-secret-for-tests-0123456789";
const DEST = "0x000000000000000000000000000000000000b0b0";

describeDb("claim by X reply", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  let sender: string;
  beforeAll(async () => {
    t = await freshDatabase();
    sender = randomUUID();
    await t.db.insert(users).values({ id: sender, name: "S", email: `${sender}@example.com` });
  });
  afterAll(async () => {
    await t?.drop();
  });

  let n = 30_000;
  /**
   * A held escrow payment for an X account, with claim by reply on unless the sender left it off. The
   * recipient is linked to a Fazer user unless `linked` is false, as most escrow recipients aren't.
   */
  async function heldFor(opts: { linked?: boolean; replyOn?: boolean; accountCreatedAt?: Date } = {}) {
    const xUserId = String(n++);
    if (opts.linked !== false) {
      const userId = randomUUID();
      await t.db.insert(users).values({ id: userId, name: "R", email: `${userId}@example.com` });
      await t.db.insert(identities).values({ userId, platform: "x", accountId: xUserId, username: `r${xUserId}`, accountCreatedAt: opts.accountCreatedAt ?? null });
    }
    const salt = `0x${randomUUID().replaceAll("-", "").padEnd(64, "0")}` as Hex;
    const [row] = await t.db
      .insert(payments)
      .values({
        senderUserId: sender,
        idempotencyKey: randomUUID(),
        requestFingerprint: `h|${n}`,
        recipientAccountId: xUserId,
        recipientHandle: "newuser",
        route: "escrow",
        status: "held",
        tokenAddress: USDC_ADDRESS.toLowerCase(),
        amountUnits: 25_000_000n,
        feeUnits: 200_000n,
        escrowSalt: salt,
        escrowRecipientKey: recipientKey("x", xUserId, salt),
        escrowDepositId: BigInt(n++),
        refundDays: 7,
        replyClaim: opts.replyOn ?? true,
        expiresAt: new Date(Date.now() + 6 * 24 * 60 * 60 * 1000),
        createdAt: new Date(Date.now() - 60 * 60 * 1000),
      })
      .returning();
    return { row, xUserId, claimUrl: `${SITE}/claim/${claimToken(row.id, SECRET)}` };
  }

  /** A fake X search: the post sharing each claim link, and the replies in its conversation. */
  function fakeX(world: { posts: Record<string, XPost[]>; replies: Record<string, XPost[]> }) {
    const queries: string[] = [];
    return {
      queries,
      search: async (query: string) => {
        queries.push(query);
        const url = query.match(/^url:"(.+)"$/)?.[1];
        if (url) return world.posts[url] ?? [];
        const convo = query.match(/^conversation_id:(\d+)/)?.[1];
        return convo ? (world.replies[convo] ?? []) : [];
      },
    };
  }

  const post = (id: string, authorId: string, text: string, minutesAgo = 10, conversationId = id, authorCreatedAt: Date | null = null): XPost => ({
    id,
    authorId,
    text,
    conversationId,
    createdAt: new Date(Date.now() - minutesAgo * 60 * 1000).toISOString(),
    authorCreatedAt: authorCreatedAt?.toISOString() ?? null,
  });
  const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  const deps = (x: ReturnType<typeof fakeX>): ReplyClaimDeps => ({
    search: x.search,
    claim: { signer: SIGNER, escrow: ESCROW },
    site: SITE,
    claimSecret: SECRET,
  });

  const reload = async (id: string) => (await t.db.select().from(payments).where(eq(payments.id, id)))[0];

  it("reads exactly one address from a reply", () => {
    expect(parseReplyAddress(`@sender thanks! ${DEST}`)).toBe(DEST);
    expect(parseReplyAddress(`send to ${DEST.toUpperCase().replace("0X", "0x")} please`)).toBe(DEST);
    expect(parseReplyAddress(`${DEST} or 0x000000000000000000000000000000000000c0c0`)).toBeNull();
    expect(parseReplyAddress("no address here")).toBeNull();
    expect(parseReplyAddress("0x1234")).toBeNull();
    // A transaction hash must not be read as an address from its first 40 characters.
    expect(parseReplyAddress(`tx 0x${"ab".repeat(32)}`)).toBeNull();
  });

  it("claims to the address the recipient replied with, on the post that shared the claim link", async () => {
    const p = await heldFor();
    const x = fakeX({
      posts: { [p.claimUrl]: [post("100", "999", `@newuser sent you USDC ${p.claimUrl}`)] },
      replies: { "100": [post("101", p.xUserId, `${DEST} thanks`, 5, "100")] },
    });
    const report = await runReplyClaims(t.db, deps(x));
    expect(report.claimed).toContain(p.row.id);
    expect(await reload(p.row.id)).toMatchObject({ claimedTo: DEST, status: "held" });
    expect((await reload(p.row.id)).claimSignature).toMatch(/^0x/);
  });

  it("ignores replies from anyone but the recipient's X account", async () => {
    const p = await heldFor();
    const x = fakeX({
      posts: { [p.claimUrl]: [post("200", "999", p.claimUrl)] },
      replies: { "200": [post("201", "31337", `mine! ${DEST}`, 5, "200")] },
    });
    await runReplyClaims(t.db, deps(x));
    expect((await reload(p.row.id)).claimSignature).toBeNull();
  });

  it("ignores a reply older than the payment, or with two addresses", async () => {
    const p = await heldFor();
    const x = fakeX({
      posts: { [p.claimUrl]: [post("300", "999", p.claimUrl)] },
      replies: {
        "300": [post("301", p.xUserId, `old ${DEST}`, 24 * 60, "300"), post("302", p.xUserId, `${DEST} 0x000000000000000000000000000000000000c0c0`, 5, "300")],
      },
    });
    await runReplyClaims(t.db, deps(x));
    expect((await reload(p.row.id)).claimSignature).toBeNull();
  });

  it("does nothing, and asks X nothing, when the sender left claim by reply off", async () => {
    const off = await heldFor({ replyOn: false });
    const offUnlinked = await heldFor({ linked: false, replyOn: false });
    const x = fakeX({ posts: {}, replies: {} });
    await runReplyClaims(t.db, deps(x));
    expect(x.queries.filter((q) => q.includes(claimToken(off.row.id, SECRET)) || q.includes(claimToken(offUnlinked.row.id, SECRET)))).toEqual([]);
  });

  it("lets someone not on Fazer claim by reply, with their account age from X's data on the reply", async () => {
    const policy = { minAccountAgeDays: 7, maxClaimsPerDay: 10 };
    const established = await heldFor({ linked: false });
    const young = await heldFor({ linked: false });
    const unknown = await heldFor({ linked: false });
    const x = fakeX({
      posts: {
        [established.claimUrl]: [post("800", "999", established.claimUrl)],
        [young.claimUrl]: [post("810", "999", young.claimUrl)],
        [unknown.claimUrl]: [post("820", "999", unknown.claimUrl)],
      },
      replies: {
        "800": [post("801", established.xUserId, DEST, 5, "800", daysAgo(400))],
        "810": [post("811", young.xUserId, DEST, 5, "810", daysAgo(2))],
        "820": [post("821", unknown.xUserId, DEST, 5, "820", null)],
      },
    });
    const report = await runReplyClaims(t.db, { ...deps(x), claim: { signer: SIGNER, escrow: ESCROW, policy } });
    expect(report.claimed).toContain(established.row.id);
    expect((await reload(young.row.id)).claimSignature).toBeNull();
    // An account X gave no age for is treated as too new, never as old enough.
    expect((await reload(unknown.row.id)).claimSignature).toBeNull();
  });

  it("leaves a payment with a live claim alone", async () => {
    const p = await heldFor();
    await t.db
      .update(payments)
      .set({ claimedTo: "0x000000000000000000000000000000000000c0c0", claimSignature: `0x${"aa".repeat(65)}`, claimDeadline: new Date(Date.now() + 10 * 60 * 1000) })
      .where(eq(payments.id, p.row.id));
    const x = fakeX({ posts: { [p.claimUrl]: [post("400", "999", p.claimUrl)] }, replies: { "400": [post("401", p.xUserId, DEST, 5, "400")] } });
    await runReplyClaims(t.db, deps(x));
    expect((await reload(p.row.id)).claimedTo).toBe("0x000000000000000000000000000000000000c0c0");
    // And it spends no (paid) X API calls on it.
    expect(x.queries.filter((q) => q.includes(claimToken(p.row.id, SECRET)))).toEqual([]);
  });

  it("keeps going when X fails for one payment", async () => {
    const broken = await heldFor();
    const fine = await heldFor();
    const world = fakeX({
      posts: { [fine.claimUrl]: [post("500", "999", fine.claimUrl)] },
      replies: { "500": [post("501", fine.xUserId, DEST, 5, "500")] },
    });
    const flaky: ReplyClaimDeps = {
      ...deps(world),
      search: async (q) => {
        if (q.includes(claimToken(broken.row.id, SECRET))) throw new Error("X rate limit");
        return world.search(q);
      },
    };
    const report = await runReplyClaims(t.db, flaky);
    expect(report.claimed).toContain(fine.row.id);
    expect(report.errors).toBeGreaterThanOrEqual(1);
  });

  it("applies the claim abuse checks to reply claims too, using the account age recorded at link time", async () => {
    const young = await heldFor({ accountCreatedAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000) });
    const x = fakeX({
      posts: { [young.claimUrl]: [post("600", "999", young.claimUrl)] },
      replies: { "600": [post("601", young.xUserId, DEST, 5, "600")] },
    });
    await runReplyClaims(t.db, { ...deps(x), claim: { signer: SIGNER, escrow: ESCROW, policy: { minAccountAgeDays: 7, maxClaimsPerDay: 10 } } });
    expect((await reload(young.row.id)).claimSignature).toBeNull();
  });

  it("lets an established linked account claim by reply under the same checks", async () => {
    const established = await heldFor({ accountCreatedAt: new Date(Date.now() - 400 * 24 * 60 * 60 * 1000) });
    const x = fakeX({
      posts: { [established.claimUrl]: [post("700", "999", established.claimUrl)] },
      replies: { "700": [post("701", established.xUserId, DEST, 5, "700")] },
    });
    const report = await runReplyClaims(t.db, { ...deps(x), claim: { signer: SIGNER, escrow: ESCROW, policy: { minAccountAgeDays: 7, maxClaimsPerDay: 10 } } });
    expect(report.claimed).toContain(established.row.id);
  });

  it("claims a payment sent by an X reply from the reply's thread, where no link was shared", async () => {
    const p = await heldFor({ linked: false });
    await t.db.insert(xMentions).values({
      postId: "880",
      authorAccountId: "31337",
      authorHandle: "sender",
      recipientAccountId: p.xUserId,
      recipientHandle: "newuser",
      amountUnits: p.row.amountUnits,
      conversationId: "800",
      postedAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
      status: "paid",
      paymentId: p.row.id,
    });
    const x = fakeX({ posts: {}, replies: { "800": [post("881", p.xUserId, `@FazerBot ${DEST}`, 5, "800")] } });
    const report = await runReplyClaims(t.db, deps(x));
    expect(report.claimed).toContain(p.row.id);
    expect(await reload(p.row.id)).toMatchObject({ claimedTo: DEST });
    // Only the recipient's replies are read in the thread.
    expect(x.queries).toContain(`conversation_id:800 is:reply from:${p.xUserId}`);
  });

  it("drops stranger claim-mention spam, waits for on-chain finality, and replies with full Claim Hash", async () => {
    const p1 = await heldFor({ linked: false });
    const p2 = await heldFor({ linked: false });
    const pFail = await heldFor({ linked: false });
    // Give p1 and p2 the same recipient and distinct claim codes to test selective #code vs batch claim.
    await t.db.update(payments).set({ claimCode: "6473874" }).where(eq(payments.id, p1.row.id));
    await t.db.update(payments).set({ recipientAccountId: p1.xUserId, escrowRecipientKey: recipientKey("x", p1.xUserId, p2.row.escrowSalt as Hex), claimCode: "9998887" }).where(eq(payments.id, p2.row.id));
    await t.db.update(payments).set({ claimCode: "5554443" }).where(eq(payments.id, pFail.row.id));

    const bot = { userId: "900", username: "FazerBot" };
    const spamMention = {
      id: "9100",
      authorId: "777777",
      authorUsername: "spammer",
      authorCreatedAt: daysAgo(400).toISOString(),
      text: `@FazerBot claim ${DEST}`,
      conversationId: "9100",
      createdAt: new Date().toISOString(),
      inReplyToUserId: null,
      inReplyToUsername: null,
      editHistoryIds: ["9100"],
      mentionIds: ["900"],
      referencedTypes: [],
      repliedTo: null,
    };
    const selectiveMention = {
      ...spamMention,
      id: "9101",
      authorId: p1.xUserId,
      authorUsername: null,
      authorCreatedAt: null,
      text: `@FazerBot claim #6473874 ${DEST}`,
      conversationId: "9101",
      editHistoryIds: ["9101"],
    };
    const failMention = {
      ...spamMention,
      id: "9102",
      editHistoryIds: ["9102"],
      authorId: pFail.xUserId,
      authorUsername: "failuser",
      authorCreatedAt: daysAgo(400).toISOString(),
      text: `@FazerBot claim #5554443 ${DEST}`,
      conversationId: "9102",
    };

    const queued = await ingestClaimMentions(t.db, [spamMention, selectiveMention, failMention], bot);
    expect(queued).toBe(2);
    expect((await t.db.select().from(xClaimMentions).where(eq(xClaimMentions.postId, "9100")))).toEqual([]);

    // Phase 1: sign claim lazily using fetchUser for unlinked p1; nothing replies before on-chain finality.
    const res = await runClaimMentions(t.db, {
      claim: { signer: SIGNER, escrow: ESCROW, policy: { minAccountAgeDays: 7, maxClaimsPerDay: 10 } },
      fetchUser: async (userId) =>
        userId === p1.xUserId ? { id: userId, username: "zax", createdAt: daysAgo(400).toISOString() } : null,
    });
    expect(res.claimed).toContain(p1.row.id);
    expect(res.claimed).toContain(pFail.row.id);
    expect((await reload(p1.row.id)).claimedTo).toBe(DEST);
    expect((await reload(p2.row.id)).claimSignature).toBeNull();
    expect((await t.db.select().from(xClaimMentions).where(eq(xClaimMentions.postId, "9101")))[0]).toMatchObject({
      status: "claiming",
      claimedPaymentIds: [p1.row.id],
      replyPostId: null,
    });

    // Phase 2 before finality: stays pending with 0 replies sent.
    const replies: string[] = [];
    const beforeFinality = await sendConfirmedClaimReplies(t.db, {
      reply: async (_inReplyTo, text) => {
        replies.push(text);
        return "9200";
      },
    });
    expect(beforeFinality).toMatchObject({ replied: 0, pending: 2 });
    expect(replies).toEqual([]);

    // Simulate Arc finality for p1, and relay failure for pFail (signature cleared).
    const txHash = `0x${"12".repeat(32)}`;
    await t.db.update(payments).set({ status: "claimed", claimTxHash: txHash }).where(eq(payments.id, p1.row.id));
    await t.db.update(payments).set({ claimSignature: null, claimCircleTxId: null, claimedTo: null, claimDeadline: null }).where(eq(payments.id, pFail.row.id));

    const afterFinality = await sendConfirmedClaimReplies(t.db, {
      reply: async (_inReplyTo, text) => {
        replies.push(text);
        return "9200";
      },
    });
    expect(afterFinality).toMatchObject({ replied: 1, refused: 1, pending: 0 });
    expect(replies).toHaveLength(1);
    expect(replies[0]).toContain("#6473874");
    expect(replies[0]).toContain(`Claim Hash: ${txHash}`);
    expect((await t.db.select().from(xClaimMentions).where(eq(xClaimMentions.postId, "9101")))[0]).toMatchObject({
      status: "claimed",
      replyPostId: "9200",
    });
    expect((await t.db.select().from(xClaimMentions).where(eq(xClaimMentions.postId, "9102")))[0]).toMatchObject({
      status: "refused",
      reason: "claim_relay_failed",
      replyPostId: null,
    });
  });
});
