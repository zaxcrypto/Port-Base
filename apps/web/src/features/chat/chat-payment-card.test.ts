import { readFileSync } from "fs";
import { join } from "path";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(join(__dirname, p), "utf8");

describe("in-chat payment card bubble", () => {
  it("labels direct transfers Sent / Received / Refunded / Pending, never Claimed", () => {
    for (const file of ["chat-page-view.tsx", "components/chat-active-thread.tsx"]) {
      const src = read(file);
      const statusBlocks = src.match(/const statusLabel =[\s\S]*?;/g) ?? [];
      expect(statusBlocks.length).toBeGreaterThan(0);
      for (const block of statusBlocks) {
        expect(block).toContain('isOutgoing ? "Sent" : "Received"');
        expect(block).toContain('"Refunded"');
        expect(block).not.toContain('"Claimed"');
        expect(block).not.toContain('"Pending claim"');
      }
    }
  });

  it("does not render a redundant top row or Explorer link on the compact bubble", () => {
    const page = read("chat-page-view.tsx");
    const bubble = page.slice(page.indexOf("{msg.payment ? (() => {"), page.indexOf("{/* Bottom row: Status badge"));
    expect(bubble).not.toContain("Explorer");
    expect(bubble).not.toContain("verifiedExplorerUrl");
    const thread = read("components/chat-active-thread.tsx");
    expect(thread).not.toContain("verifiedExplorerUrl");
    expect(thread).not.toContain("ExternalLink");
  });

  it("keeps View on Explorer inside the Payment Details drawer", () => {
    expect(read("chat-page-view.tsx")).toContain("View on Explorer");
  });
});
