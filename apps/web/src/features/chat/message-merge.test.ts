import { describe, expect, it } from "vitest";
import type { ChatMessage } from "./types";
import { mergeChatMessages } from "./message-merge";

const msg = (id: string, iso: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  senderId: "me",
  kind: "text",
  text: `m-${id}`,
  timestamp: "12:00",
  createdAtIso: iso,
  dateGroup: "Today",
  isOutgoing: true,
  ...extra,
});

describe("mergeChatMessages", () => {
  it("prepends an older page in createdAt order", () => {
    const existing = [msg("c", "2026-01-01T10:02:00Z"), msg("d", "2026-01-01T10:03:00Z")];
    const older = [msg("a", "2026-01-01T10:00:00Z"), msg("b", "2026-01-01T10:01:00Z")];
    const merged = mergeChatMessages(existing, older);
    expect(merged.map((m) => m.id)).toEqual(["a", "b", "c", "d"]);
  });

  it("dedupes by id and lets the incoming copy win", () => {
    const existing = [msg("a", "2026-01-01T10:00:00Z", { status: "sent" })];
    const merged = mergeChatMessages(existing, [msg("a", "2026-01-01T10:00:00Z", { status: "read" })]);
    expect(merged).toHaveLength(1);
    expect(merged[0].status).toBe("read");
  });

  it("replaces an optimistic send that shares a clientId", () => {
    const optimistic = msg("pending-x1", "2026-01-01T10:00:00Z", { clientId: "x1", status: "sending" });
    const serverCopy = msg("real-id", "2026-01-01T10:00:01Z", { clientId: "x1", status: "sent" });
    const merged = mergeChatMessages([optimistic], [serverCopy]);
    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe("real-id");
    expect(merged[0].status).toBe("sent");
  });

  it("merges a background newest-page refresh without dropping older pages", () => {
    const loaded = [msg("a", "2026-01-01T10:00:00Z"), msg("b", "2026-01-01T10:01:00Z"), msg("c", "2026-01-01T10:02:00Z")];
    const refreshed = [msg("b", "2026-01-01T10:01:00Z"), msg("c", "2026-01-01T10:02:00Z"), msg("d", "2026-01-01T10:03:00Z")];
    const merged = mergeChatMessages(loaded, refreshed);
    expect(merged.map((m) => m.id)).toEqual(["a", "b", "c", "d"]);
  });

  it("returns the existing array untouched for empty input", () => {
    const existing = [msg("a", "2026-01-01T10:00:00Z")];
    expect(mergeChatMessages(existing, [])).toBe(existing);
  });

  it("carries the optimistic plaintext onto a server echo whose re-decryption failed", () => {
    // THE regression test for the flipping outgoing bubble: the echo arrives with the same
    // clientId but decryptError set; the locally known plaintext must survive the swap.
    const optimistic = msg("opt-x1", "2026-01-01T10:00:00Z", { clientId: "x1", status: "sending", text: "hello there" });
    const echo = msg("real-id", "2026-01-01T10:00:01Z", {
      clientId: "x1",
      status: "sent",
      text: "Encrypted message",
      decryptError: true,
    });
    const merged = mergeChatMessages([optimistic], [echo]);
    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe("real-id");
    expect(merged[0].text).toBe("hello there");
    expect(merged[0].decryptError).toBeUndefined();
    expect(merged[0].status).toBe("sent");
  });

  it("never downgrades known plaintext on a same-id re-poll that fails decryption", () => {
    const decrypted = msg("a", "2026-01-01T10:00:00Z", { text: "Readable plaintext" });
    const failedRepoll = msg("a", "2026-01-01T10:00:00Z", { text: "Encrypted message", decryptError: true, status: "delivered" });
    const merged = mergeChatMessages([decrypted], [failedRepoll]);
    expect(merged).toHaveLength(1);
    expect(merged[0].text).toBe("Readable plaintext");
    expect(merged[0].decryptError).toBeUndefined();
    expect(merged[0].status).toBe("delivered");
  });

  it("still shows the placeholder when decryption fails for a never-decrypted message", () => {
    const echo = msg("real-id", "2026-01-01T10:00:01Z", { text: "Encrypted message", decryptError: true });
    const merged = mergeChatMessages([], [echo]);
    expect(merged[0].text).toBe("Encrypted message");
    expect(merged[0].decryptError).toBe(true);
  });

  it("never resurrects plaintext onto a message deleted server-side", () => {
    const decrypted = msg("a", "2026-01-01T10:00:00Z", { text: "Readable plaintext" });
    const deleted = msg("a", "2026-01-01T10:00:00Z", {
      text: "Encrypted message",
      decryptError: true,
      isDeleted: true,
    });
    const merged = mergeChatMessages([decrypted], [deleted]);
    expect(merged[0].text).toBe("Encrypted message");
    expect(merged[0].decryptError).toBe(true);
  });

  it("a successful re-decryption always wins over the inherited plaintext", () => {
    const optimistic = msg("opt-x1", "2026-01-01T10:00:00Z", { clientId: "x1", text: "hello there" });
    const echo = msg("real-id", "2026-01-01T10:00:01Z", { clientId: "x1", text: "hello there" });
    const merged = mergeChatMessages([optimistic], [echo]);
    expect(merged[0].text).toBe("hello there");
    expect(merged[0].id).toBe("real-id");
  });
});
