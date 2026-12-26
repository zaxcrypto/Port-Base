import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const readSrc = (rel: string) => readFileSync(resolve(process.cwd(), "src", rel), "utf8");

describe("Arc Studio audit quick-win security fixes (#129, #131, #145, #155)", () => {
  it("#131: asset-detail, asset-activity, and tokenized-stock-catalog key rate limits per IP", () => {
    expect(readSrc("app/api/asset-detail/route.ts")).toContain("limitRequest(`asset-detail:${clientIp(request.headers)}`, 60)");
    expect(readSrc("app/api/asset-activity/route.ts")).toContain("limitRequest(`asset-activity:${clientIp(request.headers)}`, 90)");
    expect(readSrc("app/api/tokenized-stock-catalog/route.ts")).toContain(
      "limitRequest(`tokenized-stock-catalog:${clientIp(request.headers)}`, 300, 60_000",
    );
  });

  it("#145: chat incoming decrypt never falls back to attacker-controlled payload.payment", () => {
    const chat = readSrc("features/chat/chat-context.tsx");
    expect(chat).not.toContain("env.payment ?? payload.payment");
    expect(chat).not.toContain("env.payment ?? cachedPayload.payment");
  });

  it("#155: relayer low-gas alert passes network mode on every call site", () => {
    const relayer = readSrc("lib/relayer-engine.ts");
    const calls = relayer.match(/alertLowRelayerGas\([^)]+\)/g) ?? [];
    // Definition + 2 call sites: both call sites must pass 4 arguments including mode.
    const invocations = calls.filter((c) => !c.includes("chainId: CctpChainId"));
    expect(invocations.length).toBeGreaterThanOrEqual(2);
    for (const inv of invocations) {
      expect(inv.split(",").length).toBe(4);
      expect(inv).toContain("mode");
    }
  });

  it("#129: cron payments loads claimSignerAccount lazily inside claim phases only", () => {
    const cron = readSrc("app/api/cron/payments/route.ts");
    expect(cron).toContain("const loadClaimConfig = async () => ({");
    expect(cron).not.toContain("const claimSigner = await claimSignerAccount(mode);");
  });
});
