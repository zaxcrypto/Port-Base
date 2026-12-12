import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Permanent guards for chat send reliability: no silent message drops, visible
// retryable failures with clientId idempotency, and security-code notice anti-spam.

const ctx = readFileSync(join(__dirname, "chat-context.tsx"), "utf8");
const thread = readFileSync(join(__dirname, "components", "chat-active-thread.tsx"), "utf8");
const resetRoute = readFileSync(join(__dirname, "..", "..", "app", "api", "chat", "keys", "reset", "route.ts"), "utf8");

describe("zero silent message drops", () => {
  it("never drops a typed message when keys are still bootstrapping", () => {
    // The early keyless path must wait for the in-flight bootstrap instead of returning void.
    expect(ctx).toContain("await Promise.race([e2eeInitRef.current");
    // And when keys stay unavailable it must surface a visible failed bubble, not vanish.
    expect(ctx).toContain('status: "failed"');
    expect(ctx).toContain("Tap the message to retry");
  });

  it("appends the optimistic bubble replacing any stale copy of the same clientId", () => {
    expect(ctx).toContain("messages: [...c.messages.filter((m) => m.clientId !== clientId), optimistic]");
  });

  it("reuses the caller clientId so retries stay idempotent server-side", () => {
    expect(ctx).toContain("const clientId = opts.clientId ?? crypto.randomUUID();");
  });

  it("offers resendMessage reusing the same clientId (server dedupes by unique index)", () => {
    expect(ctx).toContain("resendMessage: (conversationId: string, clientId: string) => Promise<void>;");
    expect(ctx).toContain("paymentTransferId: failed.payment?.transferId, clientId");
  });
});

describe("failed messages are visible and retryable in the thread UI", () => {
  it("renders a tap-to-retry affordance wired to resendMessage", () => {
    expect(thread).toContain("Failed · Tap to retry");
    expect(thread).toContain("resendMessage(conversation.id, msg.clientId");
  });
});

describe("security code notice anti-spam", () => {
  it("dedupes reset notices within a time window, not only when latest overall", () => {
    expect(resetRoute).toContain('eq(chatMessages.kind, "system")');
    expect(resetRoute).toContain("eq(chatMessages.senderId, user.id)");
    expect(resetRoute).toContain("15 * 60 * 1000");
  });

  it("never emits em dashes in the retry copy", () => {
    expect(thread).not.toContain(`Failed ${String.fromCharCode(0x2014)} Tap to retry`);
  });
});
