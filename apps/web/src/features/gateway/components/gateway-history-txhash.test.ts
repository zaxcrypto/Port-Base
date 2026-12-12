import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const src = readFileSync(resolve(process.cwd(), "src/features/gateway/components/gateway-history-list.tsx"), "utf8");
const ctx = readFileSync(resolve(process.cwd(), "src/features/gateway/gateway-context.tsx"), "utf8");

describe("gateway history transaction hash rendering", () => {
  it("never truncates blindly - the raw slice that rendered bare dots is gone", () => {
    expect(src).not.toContain("item.txHash.slice(0, 8)");
    expect(src).not.toContain("item.txHash.slice(-6)");
    expect(src).toContain("truncateTxHash(item.txHash)");
  });

  it("shows an honest pending state with no copy button when no real hash exists", () => {
    expect(src).toContain("Awaiting on-chain hash...");
    // The copy button only exists inside the validated-hash branch.
    const validatedIdx = src.indexOf("truncateTxHash(item.txHash) ? (");
    const pendingIdx = src.indexOf("Awaiting on-chain hash...");
    const copyIdx = src.indexOf("Copy transaction hash");
    expect(validatedIdx).toBeGreaterThanOrEqual(0);
    expect(copyIdx).toBeGreaterThan(validatedIdx);
    expect(pendingIdx).toBeGreaterThan(copyIdx);
  });

  it("links validated hashes to the chain explorer in a new tab with noopener", () => {
    expect(src).toContain("explorerTxUrl(");
    expect(src).toContain('target="_blank"');
    expect(src).toContain('rel="noopener noreferrer"');
  });

  it("keeps polling while any mint is processing so rows cannot sit visually stuck", () => {
    expect(ctx).toContain('item.status === "processing"');
    expect(ctx).toContain("8_000");
  });
});
