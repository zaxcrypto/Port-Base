import { describe, expect, it } from "vitest";
import { claimedMentionText, parseClaimCode, parseClaimMention, parseReplyAddress } from "./reply-claims";
import type { XMention } from "./x-bot";

const BOT = { userId: "900", username: "FazerBot" };
const DEST = "0x000000000000000000000000000000000000b0b0";

function mention(over: Partial<XMention> = {}): XMention {
  return {
    id: "700",
    authorId: "100",
    authorUsername: "zax",
    authorCreatedAt: "2020-01-01T00:00:00.000Z",
    text: `@FazerBot claim ${DEST}`,
    conversationId: "700",
    createdAt: "2026-11-18T10:00:00.000Z",
    inReplyToUserId: null,
    inReplyToUsername: null,
    editHistoryIds: ["700"],
    mentionIds: [BOT.userId],
    mentions: [{ id: BOT.userId, username: BOT.username }],
    referencedTypes: [],
    repliedTo: null,
    ...over,
  };
}

describe("parseReplyAddress", () => {
  it("accepts one valid 0x EVM address and rejects zero, two, or tx hashes", () => {
    expect(parseReplyAddress(`@FazerBot ${DEST.toUpperCase().replace("0X", "0x")}`)).toBe(DEST);
    expect(parseReplyAddress("no address here")).toBeNull();
    expect(parseReplyAddress(`${DEST} 0x000000000000000000000000000000000000c0c0`)).toBeNull();
    expect(parseReplyAddress(`0x${"ab".repeat(32)}`)).toBeNull();
  });
});

describe("parseClaimCode", () => {
  it("reads one 7-8 digit code and rejects ambiguous multiple codes", () => {
    expect(parseClaimCode("@FazerBot claim #6473874")).toBe("6473874");
    expect(parseClaimCode("@FazerBot #12345678")).toBe("12345678");
    expect(parseClaimCode("@FazerBot claim")).toBeNull();
    expect(parseClaimCode("@FazerBot #6473874 #7654321")).toBe("ambiguous");
  });
});

describe("parseClaimMention", () => {
  it("requires a single #claimCode: blanket claims are rejected, 7 and 8 digit codes accepted", () => {
    // A bare "@bot claim <address>" or a code-free bot reply can never settle.
    expect(parseClaimMention(mention(), BOT)).toBeNull();
    expect(parseClaimMention(mention({ text: `@FazerBot claim ${DEST}` }), BOT)).toBeNull();
    expect(
      parseClaimMention(
        mention({
          text: `@FazerBot ${DEST}`,
          inReplyToUserId: BOT.userId,
          inReplyToUsername: BOT.username,
          referencedTypes: ["replied_to"],
          repliedTo: { id: "699", authorId: BOT.userId, mentionIds: ["100"] },
        }),
        BOT,
      ),
    ).toBeNull();

    // Legacy 7-digit, new 8-digit Mainnet-range, and new 8-digit Testnet-range codes all parse.
    expect(parseClaimMention(mention({ text: `@FazerBot claim #6473874 usdc ${DEST}` }), BOT)).toEqual({
      destination: DEST,
      claimCode: "6473874",
      token: "USDC",
      explicitAll: true,
    });
    expect(parseClaimMention(mention({ text: `@fazerbot #12345678 ${DEST}` }), BOT)).toEqual({
      destination: DEST,
      claimCode: "12345678",
      token: "USDC",
      explicitAll: false,
    });
    expect(parseClaimMention(mention({ text: `@FazerBot claim #91234567 ${DEST}` }), BOT)).toEqual({
      destination: DEST,
      claimCode: "91234567",
      token: "USDC",
      explicitAll: true,
    });
  });

  it("refuses edits, quotes, send commands, unsupported tickers, and spoofed/multiple addresses", () => {
    expect(parseClaimMention(mention({ id: "701", editHistoryIds: ["700", "701"] }), BOT)).toBeNull();
    expect(parseClaimMention(mention({ referencedTypes: ["quoted"] }), BOT)).toBeNull();
    expect(parseClaimMention(mention({ authorId: BOT.userId }), BOT)).toBeNull();
    expect(parseClaimMention(mention({ mentionIds: [] }), BOT)).toBeNull();
    expect(parseClaimMention(mention({ text: `@FazerBot send 10 usdc ${DEST}` }), BOT)).toBeNull();
    expect(parseClaimMention(mention({ text: `@FazerBot claim sol ${DEST}` }), BOT)).toBeNull();
    expect(parseClaimMention(mention({ text: `@FazerBot claim eth ${DEST}` }), BOT)).toBeNull();
    expect(parseClaimMention(mention({ text: `@FazerBot claim ${DEST} @FazerBot` }), BOT)).toBeNull();
    expect(parseClaimMention(mention({ text: `@FazerBotFan claim ${DEST}` }), BOT)).toBeNull();
    expect(parseClaimMention(mention({ text: `@FazerBot claim #6473874 #9999999 ${DEST}` }), BOT)).toBeNull();
    expect(parseClaimMention(mention({ text: `@FazerBot claim ${DEST} 0x000000000000000000000000000000000000c0c0` }), BOT)).toBeNull();
  });
});

describe("claimedMentionText", () => {
  const hash1 = `0x${"ab".repeat(32)}`;
  const hash2 = `0x${"cd".repeat(32)}`;
  const hash3 = `0x${"ef".repeat(32)}`;

  it("formats single and batch confirmations with verified claim hashes, zero links, within 280 chars", () => {
    const single = claimedMentionText({
      recipientHandle: "0x_zax",
      destination: DEST,
      claimedCount: 1,
      totalReceiveUnits: 100_000_000n,
      claimCode: "6473874",
      txHashes: [hash1],
    });
    const pair = claimedMentionText({
      recipientHandle: "0x_zax",
      destination: DEST,
      claimedCount: 2,
      totalReceiveUnits: 25_500_000n,
      txHashes: [hash1, hash2],
    });
    const batch = claimedMentionText({
      recipientHandle: "0x_zax",
      destination: DEST,
      claimedCount: 3,
      totalReceiveUnits: 30_000_000n,
      txHashes: [hash1, hash2, hash3],
    });

    expect(single).toContain("Claimed #6473874 (100 USDC)");
    expect(single).toContain("on @arc");
    expect(single).toContain(`Claim Hash: ${hash1}`);
    expect(pair).toContain("Claimed 2 payments (25.5 USDC)");
    expect(pair).toContain(`Claim Hashes:\n${hash1}\n${hash2}`);
    expect(batch).toContain(`Claim Hash: ${hash1} (+2 more)`);

    for (const t of [single, pair, batch]) {
      expect(t.length).toBeLessThanOrEqual(280);
      expect(t).not.toMatch(/https?:|\.(pro|app|xyz|com)\b/);
    }
  });
});

describe("claimedMentionText non-USDC batches", () => {
  it("names each token total and never says USDC for a stock batch", () => {
    const text = claimedMentionText({
      recipientHandle: "alice",
      destination: "0x1111111111111111111111111111111111111111",
      claimedCount: 1,
      totalReceiveUnits: 101_156n,
      claimCode: "6017018",
      tokenTotals: [{ symbol: "SPACEX", units: 101_156n, decimals: 8 }],
    });
    expect(text).toContain("Claimed #6017018 (0.00101156 SPACEX)");
    expect(text).not.toContain("USDC");
  });

  it("mixed batches join per-token totals", () => {
    const text = claimedMentionText({
      recipientHandle: "alice",
      destination: "0x1111111111111111111111111111111111111111",
      claimedCount: 2,
      totalReceiveUnits: 0n,
      tokenTotals: [
        { symbol: "USDC", units: 20_000_000n, decimals: 6 },
        { symbol: "META", units: 22_826n, decimals: 8 },
      ],
    });
    expect(text).toContain("20 USDC + 0.00022826 META");
  });

  it("omitted tokenTotals keeps the byte-identical USDC format", () => {
    const text = claimedMentionText({
      recipientHandle: "alice",
      destination: "0x1111111111111111111111111111111111111111",
      claimedCount: 1,
      totalReceiveUnits: 20_000_000n,
      claimCode: "1234567",
    });
    expect(text).toContain("(20 USDC)");
  });
});

/* ---------------------------------------------------------------- */
/* $5 minimum, waitlist search batching, cursor poll, mode isolation */
/* ---------------------------------------------------------------- */

import type { Database } from "@/db/client";
import {
  buildWaitlistSearchQueries,
  ingestClaimMentions,
  pollWaitlistClaimMentions,
  X_CLAIM_BACKOFF_CURSOR_NAME,
  X_CLAIM_SEARCH_CURSOR_NAME,
  X_SEARCH_MAX_QUERY_LEN,
} from "./reply-claims";
import { isReplyClaimAmountEligible, REPLY_CLAIM_MIN_USD, REPLY_CLAIM_MIN_USD_UNITS } from "./reply-claim-policy";
import { generateClaimCode } from "./payments";
import { XRateLimitError } from "./x-bot";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sendErrorResponse } from "./send-errors";
import { claimLinkResponse } from "./api/contract";

const paymentsSrc = readFileSync(join(__dirname, "payments.ts"), "utf8");
const intentsSrc = readFileSync(join(__dirname, "..", "app", "api", "verify", "intents", "route.ts"), "utf8");
const cronSrc = readFileSync(join(__dirname, "..", "app", "api", "cron", "x-reply-claims", "route.ts"), "utf8");
const replyClaimsSrc = readFileSync(join(__dirname, "reply-claims.ts"), "utf8");
const claimLinkRouteSrc = readFileSync(join(__dirname, "..", "app", "api", "claim", "link", "[token]", "route.ts"), "utf8");
const wizardSrc = readFileSync(join(__dirname, "..", "app", "(app)", "send", "send-wizard.tsx"), "utf8");

/** Recording drizzle stand-in: selects yield queued row batches, insert values are captured. */
function fakeDb(selects: unknown[][]) {
  const inserted: unknown[] = [];
  let used = 0;
  const chain = (rows: unknown[]): unknown =>
    new Proxy(() => undefined, {
      get(_t, prop) {
        if (prop === "then") {
          return (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
            Promise.resolve(rows).then(resolve, reject);
        }
        return () => chain(rows);
      },
      apply() {
        return chain(rows);
      },
    });
  const db = {
    select: () => chain(selects[used++] ?? []),
    insert: () => ({
      values: (v: unknown) => {
        inserted.push(v);
        return {
          onConflictDoNothing: () => ({ returning: () => Promise.resolve([{ postId: "ok" }]) }),
          onConflictDoUpdate: () => Promise.resolve(),
        };
      },
    }),
  };
  return { db: db as unknown as Database, inserted };
}

describe("$5 USD reply-claim minimum", () => {
  it("isReplyClaimAmountEligible gates at exactly $5", () => {
    expect(isReplyClaimAmountEligible(4.99)).toBe(false);
    expect(isReplyClaimAmountEligible(5)).toBe(true);
    expect(isReplyClaimAmountEligible(25)).toBe(true);
    expect(isReplyClaimAmountEligible(0)).toBe(false);
    expect(isReplyClaimAmountEligible(null)).toBe(false);
    expect(isReplyClaimAmountEligible(undefined)).toBe(false);
    expect(isReplyClaimAmountEligible(Number.NaN)).toBe(false);
    expect(REPLY_CLAIM_MIN_USD).toBe(5);
    expect(REPLY_CLAIM_MIN_USD_UNITS).toBe(5_000_000n);
  });

  it("createPayment refuses reply_claim_min_amount before any escrow work", () => {
    expect(paymentsSrc).toContain('"reply_claim_min_amount"');
    expect(paymentsSrc).toContain("REPLY_CLAIM_MIN_USD_UNITS");
    expect(paymentsSrc).toContain("input.spendEnvelopeUnits ?? (input.asset ? null : input.totalUnits)");
    const gateIdx = paymentsSrc.indexOf('reason: "reply_claim_min_amount"');
    expect(paymentsSrc.indexOf('reason: "reply_claim_on_x_only"')).toBeLessThan(gateIdx);
  });

  it("the intent route rejects sub-$5 replyClaim before creating the intent", () => {
    expect(intentsSrc).toContain("envelopeUnitPriceUsd(assetSymbol)");
    expect(intentsSrc).toContain("isReplyClaimAmountEligible(usdValue)");
    expect(intentsSrc).toContain('"REPLY_CLAIM_MIN_AMOUNT"');
  });

  it("sendErrorResponse maps the refusal to 400 REPLY_CLAIM_MIN_AMOUNT", async () => {
    const res = sendErrorResponse({ ok: false, reason: "reply_claim_min_amount" }, "x");
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("REPLY_CLAIM_MIN_AMOUNT");
    expect(body.error.message).toContain("$5");
  });

  it("the wizard disables the toggle below $5 and auto-unchecks it", () => {
    expect(wizardSrc).toContain("isReplyClaimAmountEligible(paymentUsdValue)");
    expect(wizardSrc).toContain("replyClaimBelowMin");
    expect(wizardSrc).toContain("effectivePasswordProtected || effectivePrivatePayment || replyClaimBelowMin");
    expect(wizardSrc).toContain("Available for payments worth $5 or more");
    expect(wizardSrc).toContain("if (replyClaim && replyClaimBelowMin)");
  });
});

describe("buildWaitlistSearchQueries", () => {
  it("dedupes, lowercases, strips @, and drops invalid handles", () => {
    const queries = buildWaitlistSearchQueries(["@Alice", "alice", "BOB", "bad handle!", "waytooooooooooolong"], "usefazer");
    expect(queries).toEqual(["(from:alice OR from:bob) @usefazer -is:retweet -is:quote"]);
  });

  it("batches so every query stays within the 512-char cap", () => {
    const handles = Array.from({ length: 60 }, (_, i) => `user_${String(i).padStart(4, "0")}`);
    const queries = buildWaitlistSearchQueries(handles, "usefazer");
    expect(queries.length).toBeGreaterThan(1);
    for (const q of queries) {
      expect(q.length).toBeLessThanOrEqual(X_SEARCH_MAX_QUERY_LEN);
      expect(q).toMatch(/^\(from:[a-z0-9_]+( OR from:[a-z0-9_]+)*\) @usefazer -is:retweet -is:quote$/);
    }
  });
});

describe("pollWaitlistClaimMentions", () => {
  const bot = { userId: "900", username: "FazerBot" };
  const eligible = [{ recipientHandle: "alice", accountId: "100", networkMode: "testnet" }];

  it("makes zero X API calls during an active 429 backoff", async () => {
    const future = BigInt(Date.now() + 60_000);
    const { db } = fakeDb([[{ block: future }]]);
    let called = 0;
    const res = await pollWaitlistClaimMentions(db, {
      bot,
      search: async () => {
        called++;
        return { posts: [], newestId: null, truncated: false };
      },
    });
    expect(called).toBe(0);
    expect(res.skipped).toBe("rate_limited");
    expect(res.backoffUntilMs).toBe(Number(future));
  });

  it("makes zero X API calls when no replyClaim payments are eligible", async () => {
    const { db } = fakeDb([[{ block: 0n }], []]);
    let called = 0;
    const res = await pollWaitlistClaimMentions(db, {
      bot,
      search: async () => {
        called++;
        return { posts: [], newestId: null, truncated: false };
      },
    });
    expect(called).toBe(0);
    expect(res.skipped).toBe("no_eligible_payments");
  });

  it("advances since_id only when every batch succeeds untruncated", async () => {
    const { db, inserted } = fakeDb([[{ block: 0n }], eligible, [{ block: 0n }], eligible, []]);
    const queries: string[] = [];
    const res = await pollWaitlistClaimMentions(db, {
      bot,
      search: async (query: string) => {
        queries.push(query);
        return { posts: [], newestId: "777", truncated: false };
      },
    });
    expect(queries).toEqual(["(from:alice) @FazerBot -is:retweet -is:quote"]);
    expect(res.skipped).toBeUndefined();
    expect(res.newestId).toBe("777");
    expect(inserted).toContainEqual({ name: X_CLAIM_SEARCH_CURSOR_NAME, block: 777n });
  });

  it("does not advance since_id when a batch is truncated", async () => {
    const { db, inserted } = fakeDb([[{ block: 0n }], eligible, [{ block: 0n }], eligible, []]);
    const res = await pollWaitlistClaimMentions(db, {
      bot,
      search: async () => ({ posts: [], newestId: "888", truncated: true }),
    });
    expect(res.truncated).toBe(true);
    expect(inserted.find((v) => (v as { name?: string }).name === X_CLAIM_SEARCH_CURSOR_NAME)).toBeUndefined();
  });

  it("persists the 429 backoff and leaves since_id untouched on XRateLimitError", async () => {
    const { db, inserted } = fakeDb([[{ block: 0n }], eligible, [{ block: 0n }], eligible, []]);
    const resetAt = Date.now() + 900_000;
    const res = await pollWaitlistClaimMentions(db, {
      bot,
      search: async () => {
        throw new XRateLimitError("limited", resetAt);
      },
    });
    expect(res.skipped).toBe("rate_limited");
    expect(res.backoffUntilMs).toBe(resetAt);
    expect(inserted).toContainEqual({ name: X_CLAIM_BACKOFF_CURSOR_NAME, block: BigInt(resetAt) });
    expect(inserted.find((v) => (v as { name?: string }).name === X_CLAIM_SEARCH_CURSOR_NAME)).toBeUndefined();
  });
});

describe("ingestClaimMentions networkMode isolation", () => {
  const bot = { userId: "900", username: "FazerBot" };

  it("queues nothing for a code-free mention even when the author is eligible on both modes", async () => {
    const { db, inserted } = fakeDb([
      [
        { accountId: "100", handle: "alice", networkMode: "testnet" },
        { accountId: "100", handle: "alice", networkMode: "mainnet" },
      ],
      [],
    ]);
    const queued = await ingestClaimMentions(db, [mention({ authorId: "100" })], bot);
    expect(queued).toBe(0);
    expect(inserted).toEqual([]);
  });

  it("queues a coded mention on every mode that owns (authorId, claimCode)", async () => {
    const { db, inserted } = fakeDb([
      [
        { accountId: "100", handle: "alice", networkMode: "testnet" },
        { accountId: "100", handle: "alice", networkMode: "mainnet" },
      ],
      [
        { accountId: "100", claimCode: "6473874", networkMode: "testnet" },
        { accountId: "100", claimCode: "6473874", networkMode: "mainnet" },
      ],
    ]);
    const queued = await ingestClaimMentions(db, [mention({ authorId: "100", text: `@FazerBot claim #6473874 ${DEST}` })], bot);
    expect(queued).toBe(2);
    const modes = inserted.map((v) => (v as { networkMode?: string }).networkMode).sort();
    expect(modes).toEqual(["mainnet", "testnet"]);
  });

  it("queues only the mode the named claim code belongs to", async () => {
    const { db, inserted } = fakeDb([
      [
        { accountId: "100", handle: "alice", networkMode: "testnet" },
        { accountId: "100", handle: "alice", networkMode: "mainnet" },
      ],
      [{ accountId: "100", claimCode: "6473874", networkMode: "mainnet" }],
    ]);
    const queued = await ingestClaimMentions(db, [mention({ authorId: "100", text: `@FazerBot claim #6473874 ${DEST}` })], bot);
    expect(queued).toBe(1);
    expect((inserted[0] as { networkMode?: string }).networkMode).toBe("mainnet");
  });
});

describe("claimedMentionText chain label", () => {
  const hash = `0x${"ab".repeat(32)}`;

  it("says on @base for mainnet and on @arc for testnet, with zero links", () => {
    const base = claimedMentionText({
      recipientHandle: "zax", destination: DEST, claimedCount: 1,
      totalReceiveUnits: 20_000_000n, txHashes: [hash], networkMode: "mainnet",
    });
    const arc = claimedMentionText({
      recipientHandle: "zax", destination: DEST, claimedCount: 1,
      totalReceiveUnits: 20_000_000n, txHashes: [hash], networkMode: "testnet",
    });
    expect(base).toContain("on @base");
    expect(base).not.toContain("@arc");
    expect(arc).toContain("on @arc");
    for (const t of [base, arc]) expect(t).not.toMatch(/https?:/);
  });
});

describe("x-reply-claims cron route", () => {
  it("is a 25s authed worker with a fast idle path before any X API call", () => {
    expect(cronSrc).toContain("export const maxDuration = 25;");
    expect(cronSrc).toContain('cronAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET)');
    expect(cronSrc).toContain('apiError(401, "UNAUTHORIZED"');
    expect(cronSrc.indexOf("idle: true")).toBeLessThan(cronSrc.indexOf("pollWaitlistClaimMentions(database"));
    expect(cronSrc).toContain('"x_claim_mentions" where "status" in');
    expect(cronSrc).toContain('skipped: "x_bot_unconfigured"');
    expect(cronSrc).toContain("X_CLAIM_BACKOFF_CURSOR_NAME");
    expect(cronSrc).toContain("NETWORK_MODES");
  });
});

describe("payment id hardening wiring", () => {
  it("generateClaimCode draws from disjoint per-mode 8-digit ranges inside the DB CHECK", () => {
    for (let i = 0; i < 200; i++) {
      const m = Number(generateClaimCode("mainnet"));
      const t = Number(generateClaimCode("testnet"));
      expect(m).toBeGreaterThanOrEqual(10_000_000);
      expect(m).toBeLessThanOrEqual(89_999_999);
      expect(t).toBeGreaterThanOrEqual(90_000_000);
      expect(t).toBeLessThanOrEqual(99_999_999);
      expect(generateClaimCode("mainnet")).toMatch(/^[1-8][0-9]{7}$/);
      expect(generateClaimCode("testnet")).toMatch(/^9[0-9]{7}$/);
    }
  });

  it("createPayment retries on the real payments_mode_claim_code_uidx constraint up to 8 times", () => {
    expect(paymentsSrc).toContain("generateClaimCode(mode)");
    expect(paymentsSrc).toContain('constraint === "payments_mode_claim_code_uidx" && attempt < 7');
    expect(paymentsSrc).toContain("for (let attempt = 0; attempt < 8; attempt++)");
    expect(paymentsSrc).not.toContain("payments_claim_code_unique");
  });

  it("runClaimMentions codes strictly, refuses token mismatches, and pins networkMode", () => {
    const src = replyClaimsSrc;
    expect(src).toContain('reason: "claim_code_required"');
    expect(src).toContain("targets = candidatesAfterTime.filter((p) => p.claimCode === row.claimCode)");
    expect(src).toContain('(p.tokenSymbol ?? "USDC").toUpperCase() !== (row.token ?? "USDC").toUpperCase()');
    expect(src).toContain('lastFailure = "token_mismatch"');
    expect(src).toContain("networkMode: row.networkMode,");
    expect(src).toContain("tokenSymbol: payments.tokenSymbol,");
  });

  it("claim-link summary redacts terminal non-private payments from non-owners", () => {
    const src = claimLinkRouteSrc;
    expect(src).toContain('const isTerminal = summary.status === "claimed" || summary.status === "refunded";');
    expect(src).toContain("(summary.isPrivate || isTerminal) && !ownerVerified");
    expect(src).toContain("{ redacted: true }");
    expect(src).not.toContain("summary.isPrivate ? { isPrivate: true, redacted }");
  });
});

describe("claimLinkResponse redacted terminal payload", () => {
  it("a redacted claimed non-private payment satisfies the wire contract", () => {
    const body = {
      payment: {
        id: "550e8400-e29b-41d4-a716-446655440000",
        platform: "x",
        handle: "private",
        amount: "0",
        fee: "0",
        receive: "0",
        status: "claimed",
        createdAt: new Date().toISOString(),
        expiresAt: new Date().toISOString(),
        networkMode: "testnet",
        claimFeeUnits: "0",
        token: "USDC",
        txHash: null,
        sender: { handle: "private", displayName: "Private Sender", platform: "x", avatarUrl: null, walletAddress: null },
        redacted: true,
      },
    };
    const parsed = claimLinkResponse.safeParse(body);
    expect(parsed.success).toBe(true);
  });
});
