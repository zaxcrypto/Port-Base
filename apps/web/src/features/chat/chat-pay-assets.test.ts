import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const wizard = readFileSync(join(process.cwd(), "src/features/chat/chat-pay-wizard.tsx"), "utf8");

describe("chat pay asset coverage", () => {
  it("stays cleanly USDC-only and executes through the direct Fazer rail", () => {
    // Chat payments are USDC-only (no stock token picker pills or extra stock fetch).
    expect(wizard).toContain('const selectedToken = "USDC";');
    expect(wizard).not.toContain("useTokenizedStocks");
    expect(wizard).toContain('"/api/send/fazer"');
    expect(wizard).not.toContain("tokenizedStockSeed");
  });
});
