import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { telegramRecipientMatch } from "./telegram-claim";
import { telegramUsernameAccountId } from "./telegram";

const src = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

/**
 * The recycled-username invariant: a payment sent to `@someone` (a username pseudo ID) binds the
 * first numeric owner who proves the username, and from then on ONLY that numeric ID may list or
 * claim it - whoever picks up the username later must match nothing.
 */
describe("Telegram bound-ID strictness (Batch 2A)", () => {
  const pseudo = telegramUsernameAccountId("recycledhandle");
  const originalOwner = "555000111";
  const recycledHolder = "555000222";

  it("an unbound username payment still matches the current username holder and binds", () => {
    const match = telegramRecipientMatch(
      { recipientPlatform: "telegram", recipientAccountId: pseudo, boundTelegramUserId: null },
      { id: originalOwner, username: "recycledhandle" },
    );
    expect(match).toBe("username");
  });

  it("once bound, the recycled username matches nothing for a different numeric ID", () => {
    // The original owner claimed and bound their numeric ID, then gave the username up.
    // The new holder of @recycledhandle presents a fresh, valid sign-in - and still gets nothing.
    const match = telegramRecipientMatch(
      { recipientPlatform: "telegram", recipientAccountId: pseudo, boundTelegramUserId: originalOwner },
      { id: recycledHolder, username: "recycledhandle" },
    );
    expect(match).toBeNull();
  });

  it("the bound owner keeps matching after changing their own username", () => {
    const match = telegramRecipientMatch(
      { recipientPlatform: "telegram", recipientAccountId: pseudo, boundTelegramUserId: originalOwner },
      { id: originalOwner, username: "brandnewname" },
    );
    expect(match).toBe("bound");
  });

  it("a wrong numeric ID never matches a bound payment even with the right username gone", () => {
    const match = telegramRecipientMatch(
      { recipientPlatform: "telegram", recipientAccountId: pseudo, boundTelegramUserId: originalOwner },
      { id: recycledHolder, username: "someoneelse" },
    );
    expect(match).toBeNull();
  });

  it("numeric-addressed payments match only their exact numeric recipient", () => {
    expect(
      telegramRecipientMatch(
        { recipientPlatform: "telegram", recipientAccountId: originalOwner, boundTelegramUserId: null },
        { id: originalOwner, username: "whatever" },
      ),
    ).toBe("numeric");
    expect(
      telegramRecipientMatch(
        { recipientPlatform: "telegram", recipientAccountId: originalOwner, boundTelegramUserId: null },
        { id: recycledHolder, username: "whatever" },
      ),
    ).toBeNull();
  });

  it("claim listing SQL excludes bound payments for pseudo IDs and keeps them for the bound owner", () => {
    const claims = src("src/lib/claims.ts");
    expect(claims).toContain("isTelegramUsernameAccountId(account.accountId)");
    expect(claims).toContain("and(base, isNull(payments.boundTelegramUserId))");
    expect(claims).toContain("or(base, eq(payments.boundTelegramUserId, account.accountId))");

    const bot = src("src/lib/telegram-bot.ts");
    // Both the DM claim loader and the payment history go through the one strict condition.
    expect(bot).toContain("function telegramClaimantWhere(");
    expect(bot).toContain("and(eq(payments.recipientAccountId, pseudo), isNull(payments.boundTelegramUserId))");
    const uses = bot.split("telegramClaimantWhere(").length - 1;
    expect(uses).toBeGreaterThanOrEqual(3); // definition + history + DM claim loader
  });
});

describe("Telegram group /pay reply binding (Batch 2A)", () => {
  it("binds the replied-to user's permanent numeric ID, never their mutable username", () => {
    const bot = src("src/lib/telegram-bot.ts");
    // The recipient prefill carries the numeric ID itself.
    expect(bot).toContain("recipient: replyUserId");
    // The username is not even read for recipient resolution anymore.
    const replyBlock = bot.slice(bot.indexOf("const replyFrom"), bot.indexOf("sendArgs = replyUserId"));
    expect(replyBlock).not.toContain("replyUsername ?? replyUserId");
  });

  it("treats Telegram service accounts as no recipient at all", () => {
    const bot = src("src/lib/telegram-bot.ts");
    expect(bot).toContain('"777000", "1087968824"');
    expect(bot).toContain("SERVICE_ACCOUNT_IDS.has(rawReplyUserId)");
  });
});

describe("Telegram Login Widget proof single-use (Batch 2A)", () => {
  it("consumes the proof digest atomically with expiry at auth_date + 10 minutes", () => {
    const telegram = src("src/lib/telegram.ts");
    expect(telegram).toContain("consumeTelegramWidgetProof");
    expect(telegram).toContain("onConflictDoNothing()");
    expect(telegram).toContain("tgwap:");
    // The provider refuses to construct without the consumption wiring (fail-closed by type).
    expect(telegram).toContain("consumeProof: (digest: string, expiresAt: Date) => Promise<boolean>");
    expect(telegram).toContain("if (!burned) throw");
    // Production wiring passes the real database-backed consumption.
    const services = src("src/lib/platform-services.ts");
    expect(services).toContain("consumeTelegramWidgetProof(db(), { digest, expiresAt })");
  });
});
