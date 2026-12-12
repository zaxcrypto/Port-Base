import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ctx = readFileSync(path.resolve(__dirname, "chat-context.tsx"), "utf8");
const view = readFileSync(path.resolve(__dirname, "chat-page-view.tsx"), "utf8");

describe("chat E2E entry: account-switch hygiene and instant unlock gating", () => {
  it("drops the shared /api/chat/keys cache and inflight probes on account switch", () => {
    // Regression: the shared fetch cache keys on networkMode+url, never userId, so a switched
    // account could be served the previous account's keys response for the whole TTL window
    // and the bootstrap resolved the wrong identity, delaying the unlock prompt by minutes.
    expect(ctx).toContain('invalidateSharedFetch("/api/chat/keys", { dropInflight: true })');
  });

  it("keeps bounded unauthenticated recovery alive while a chat surface is open", () => {
    // TMA account-switch handoffs resolve later than the old 4-try loop; 24 tries x 2.5s
    // covers a full minute, then stops - still finite, never an open-ended poller.
    expect(ctx).toContain("attempts < 24");
    expect(ctx).not.toContain("attempts < 4");
  });

  it("resets the E2EE status machine to idle on account switch", () => {
    expect(ctx).toContain('setE2eeStatus("idle")');
    expect(ctx).toContain('e2eeStatusRef.current = "idle"');
  });
});

describe("recipient delivery banner: explicit tri-state only", () => {
  it("never derives the banner from a missing key version alone", () => {
    expect(view).not.toContain("!activeConversation.friend.activeKeyVersion &&");
    expect(view).toContain('peerKeyStatus === "not_setup"');
  });

  it("hides the banner while the sender's own chat is locked", () => {
    expect(view).toContain('peerKeyStatus === "not_setup" && !isChatLocked');
  });

  it("treats network errors as inconclusive, never as not-setup proof", () => {
    expect(view).toContain('peerKeyResolution?.convId === activeConversation.id');
    expect(view).toContain('data?.activeKeyVersion ? "ready" : "not_setup"');
  });

  it("resolves readiness once per thread without polling", () => {
    expect(view).toContain("[convId, peerUserId, peerKeyVersion]");
    expect(view).not.toContain("setInterval");
  });
});
