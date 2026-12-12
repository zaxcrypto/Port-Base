import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const bot = readFileSync(path.resolve(__dirname, "telegram-bot.ts"), "utf8");
const claim = readFileSync(path.resolve(__dirname, "telegram-claim.ts"), "utf8");

// Matches emoji presentation characters but not ASCII or the middle dot separator.
const EMOJI = /[⌀-⚿✀-➿⬀-⯿️]/u;

describe("Telegram bot reply formatting guards", () => {
  it("the only emoji anywhere in bot copy is the single green tick on final claim confirmations", () => {
    const botLines = bot.split("\n").filter((line) => EMOJI.test(line) && !line.includes("✅"));
    const claimLines = claim.split("\n").filter((line) => EMOJI.test(line) && !line.includes("✅"));
    expect(botLines).toEqual([]);
    expect(claimLines).toEqual([]);
    expect(bot).toContain("✅ Claimed ${escapeHtml(claimedAmount)}");
    expect(claim).toContain("✅ Claimed ${escapeHtml(receive)}");
  });

  it("final claim confirmations use HTML code blocks so hashes and addresses are tap-copyable", () => {
    expect(bot).toContain("confirmLines.push(`Tx: <code>${escapeHtml(txHash)}</code>`)");
    expect(bot).toContain('parseMode: "HTML"');
    expect(claim).toContain("To: <code>${escapeHtml(row.claimedTo)}</code>");
    expect(claim).toContain('parseMode: "HTML"');
  });

  it("confirmations lead with a bold amount line and breathe with a blank separator", () => {
    expect(bot).toContain("<b>✅ Claimed ${escapeHtml(claimedAmount)} ${escapeHtml(claimedSymbol)}</b>");
    expect(bot).toContain('confirmLines.push("")');
    expect(claim).toContain("<b>✅ Claimed ${escapeHtml(receive)} ${escapeHtml(symbol)}</b>");
  });

  it("real token and stock symbols still flow through both confirmations", () => {
    expect(bot).toContain("rowSymbol(updated)");
    expect(claim).toContain("rowSymbol(row)");
    expect(bot).toContain("assetCommas(updated.amountUnits - updated.feeUnits, updated.tokenDecimals)");
    expect(claim).toContain("assetCommas(row.amountUnits - row.feeUnits, row.tokenDecimals)");
  });

  it("no raw machine dump of hashes in the old cramped format survives", () => {
    expect(bot).not.toContain("Tx Hash: ${txHash}");
    expect(claim).not.toContain("slice(0, 6)}…");
  });
});
