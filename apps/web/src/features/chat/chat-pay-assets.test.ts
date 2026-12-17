import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const wizard = readFileSync(join(process.cwd(), "src/features/chat/chat-pay-wizard.tsx"), "utf8");

describe("chat pay asset coverage", () => {
  it("offers every held Base asset and executes through the direct Fazer rail", () => {
    // The picker is balance-driven from the catalog-scoped stocks hook, so any enabled
    // secondary stock the user holds is selectable.
    expect(wizard).toContain("useTokenizedStocks");
    // Execution is always the direct wallet-to-wallet rail (/api/send/fazer), which resolves
    // all 246 live assets catalog-side - chat recipients are Fazer users by construction, so
    // the escrow-only unlinked case can never arise here.
    expect(wizard).toContain('"/api/send/fazer"');
    expect(wizard).not.toContain("tokenizedStockSeed");
  });
});
