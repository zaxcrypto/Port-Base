import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(path.resolve(__dirname, "..", rel), "utf8");
const HEAVY = /^import\s+(?!type\b)[^;]*from\s+"@\/lib\/(cctp|circle)";/m;

describe("cold-start weight: light routes never statically import the Circle/CCTP graph", () => {
  it.each([
    "lib/profiles.ts",
    "lib/services.ts",
    "app/api/wallet/stream/route.ts",
    "app/api/extension/sync/route.ts",
  ])("%s loads cctp/circle on demand only", (rel) => {
    expect(read(rel)).not.toMatch(HEAVY);
    expect(read(rel)).not.toMatch(/^import\s+(?!type\b)[^;]*from\s+"\.\/(cctp|circle)";/m);
  });

  it("the lazy provider skips the provider call for mainnet and CDP wallets", () => {
    const src = read("lib/circle-lazy.ts");
    expect(src).toContain('wallet.networkMode === "mainnet" || wallet.circleWalletId.startsWith("cdp:")');
    expect(src).toContain('await import("./circle")');
  });

  it("the stream loads the Circle/CCTP legs only inside the testnet branch", () => {
    const src = read("app/api/wallet/stream/route.ts");
    const elseAt = src.indexOf("Testnet-only legs");
    expect(elseAt).toBeGreaterThan(src.indexOf('if (mode === "mainnet")'));
    expect(src.indexOf('import("@/lib/cctp")')).toBeGreaterThan(elseAt);
  });
});
