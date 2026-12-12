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
  it("parses general, code-specific, token-filtered, and bot-reply claim mentions", () => {
    expect(parseClaimMention(mention(), BOT)).toEqual({
      destination: DEST,
      claimCode: null,
      token: "USDC",
      explicitAll: true,
    });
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
    // Replying directly to the bot's escrow announcement with an address is allowed for claiming.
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
    ).toEqual({
      destination: DEST,
      claimCode: null,
      token: "USDC",
      explicitAll: false,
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
