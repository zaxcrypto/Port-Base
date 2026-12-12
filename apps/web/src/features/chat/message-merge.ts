import type { ChatMessage } from "./types";

/**
 * Plaintext survival rule: once a message has rendered real plaintext locally (an optimistic
 * send, or an earlier successful decryption), no re-decryption failure may ever downgrade it
 * back to the "Encrypted message" placeholder. The server echo of your own message is the
 * exact same bytes you just wrote - losing it to a transient vault/peer-key/bootstrap hiccup
 * is strictly worse than trusting the plaintext you already know. Deletion markers and
 * genuine decrypt failures on never-decrypted messages are unaffected.
 */
function inheritKnownPlaintext(incoming: ChatMessage, donor: ChatMessage): ChatMessage {
  if (!incoming.decryptError || incoming.isDeleted) return incoming;
  if (donor.decryptError || donor.isDeleted) return incoming;
  if (typeof donor.text !== "string" || donor.text.length === 0) return incoming;
  return {
    ...incoming,
    text: donor.text,
    replyTo: incoming.replyTo ?? donor.replyTo,
    decryptError: undefined,
  };
}

/**
 * Merges a decrypted page (or a live incoming message) into a thread's messages.
 * Dedupes by message id, an incoming copy wins fields over the stored one, and by
 * clientId, so a server echo replaces its optimistic send. Result stays sorted by
 * createdAt (id breaks ties) so prepended older pages land in order.
 */
export function mergeChatMessages(existing: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  if (incoming.length === 0) return existing;
  const out = new Map<string, ChatMessage>();
  for (const m of existing) out.set(m.id, m);
  for (const original of incoming) {
    let m = original;
    if (m.clientId) {
      // Drop an optimistic twin carrying the same clientId under a different id - but carry
      // its plaintext across first, so the echo of your own send can never flip to the
      // undecryptable placeholder when re-decryption hiccups.
      for (const [key, cur] of out) {
        if (cur.id !== m.id && cur.clientId === m.clientId) {
          m = inheritKnownPlaintext(m, cur);
          out.delete(key);
        }
      }
    }
    const prev = out.get(m.id);
    if (prev) {
      out.set(m.id, inheritKnownPlaintext({ ...prev, ...m }, prev));
    } else {
      out.set(m.id, m);
    }
  }
  return [...out.values()].sort(
    (a, b) => Date.parse(a.createdAtIso ?? "0") - Date.parse(b.createdAtIso ?? "0") || a.id.localeCompare(b.id),
  );
}

/** Collapses consecutive identical security-code-changed notices when rendering a thread. */
export function dedupeSecurityNotices(messages: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (const msg of messages) {
    const prev = out[out.length - 1];
    const isSecurityNotice =
      msg.kind === "system" &&
      !msg.call &&
      !msg.payment &&
      typeof msg.text === "string" &&
      (msg.text.includes("Security code with") || msg.text.includes("reset your encryption keys"));
    const prevSame =
      prev &&
      prev.kind === "system" &&
      !prev.call &&
      !prev.payment &&
      prev.senderId === msg.senderId &&
      prev.text === msg.text;
    if (isSecurityNotice && prevSame) {
      out[out.length - 1] = msg;
      continue;
    }
    out.push(msg);
  }
  return out;
}
