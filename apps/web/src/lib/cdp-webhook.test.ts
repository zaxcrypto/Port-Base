import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { alreadySeen, isReplayedDelivery, markDeliveryProcessed, normalizeEvent, verifySignature } from "./cdp-webhook";

const SECRET = "cdp-webhook-test-secret";
const NOW = 1_796_800_000_000; // fixed clock, ms
const T = Math.floor(NOW / 1000);

const hmacHex = (payload: string) => createHmac("sha256", SECRET).update(payload, "utf8").digest("hex");
const sig = (body: string, t = T) => `t=${t},v0=${hmacHex(`${t}.${body}`)}`;
const v1Sig = (body: string, names: string, values: string, t = T) => `t=${t},h=${names},v1=${hmacHex(`${t}.${names}.${values}.${body}`)}`;

const headersOf = (entries: Record<string, string>) => ({
  get: (name: string) => entries[name.toLowerCase()] ?? null,
});

describe("verifySignature", () => {
  const body = JSON.stringify({ contract_address: "0x8335", parameters: { to: "0xabc" } });

  it("accepts a valid v0 signature", () => {
    expect(verifySignature(body, sig(body), SECRET, undefined, NOW)).toBe(true);
  });

  it("accepts a valid v1 signature bound to header values", () => {
    const names = "x-request-id x-forwarded-for";
    const headers = headersOf({ "x-request-id": "req-9", "x-forwarded-for": "1.2.3.4" });
    expect(verifySignature(body, v1Sig(body, names, "req-9.1.2.3.4"), SECRET, headers, NOW)).toBe(true);
  });

  it("rejects a tampered body", () => {
    expect(verifySignature(body + "x", sig(body), SECRET, undefined, NOW)).toBe(false);
  });

  it("rejects a signature made under a different secret", () => {
    const forged = `t=${T},v0=${createHmac("sha256", "wrong").update(`${T}.${body}`).digest("hex")}`;
    expect(verifySignature(body, forged, SECRET, undefined, NOW)).toBe(false);
  });

  it("rejects timestamps older than five minutes and more than five minutes ahead", () => {
    expect(verifySignature(body, sig(body, T - 301), SECRET, undefined, NOW)).toBe(false);
    expect(verifySignature(body, sig(body, T + 301), SECRET, undefined, NOW)).toBe(false);
    // The edges still pass.
    expect(verifySignature(body, sig(body, T - 300), SECRET, undefined, NOW)).toBe(true);
    expect(verifySignature(body, sig(body, T + 300), SECRET, undefined, NOW)).toBe(true);
  });

  it("rejects a missing, empty, or garbage header", () => {
    expect(verifySignature(body, "", SECRET, undefined, NOW)).toBe(false);
    expect(verifySignature(body, "   ", SECRET, undefined, NOW)).toBe(false);
    expect(verifySignature(body, "not-a-signature", SECRET, undefined, NOW)).toBe(false);
    expect(verifySignature(body, "t=notanumber,v0=ab12", SECRET, undefined, NOW)).toBe(false);
  });

  it("accepts the legacy bare-hex HMAC of the body", () => {
    expect(verifySignature(body, hmacHex(body), SECRET, undefined, NOW)).toBe(true);
  });

  it("accepts the legacy HMAC with a sha256= prefix", () => {
    expect(verifySignature(body, `sha256=${hmacHex(body)}`, SECRET, undefined, NOW)).toBe(true);
  });

  it("rejects v1 when a bound header value changed", () => {
    const names = "x-request-id";
    const signed = v1Sig(body, names, "req-9");
    const headers = headersOf({ "x-request-id": "req-10" });
    expect(verifySignature(body, signed, SECRET, headers, NOW)).toBe(false);
  });
});

describe("normalizeEvent", () => {
  it("normalizes CDP's flat onchain payload", () => {
    expect(
      normalizeEvent({
        contract_address: "0x833589FCD6EDB6E08F4C7C32D4F71B54BDA02913",
        parameters: { from: "0xAAA", to: "0xBBB", value: "42" },
        transaction_hash: "0xtx",
        log_index: 3,
      }),
    ).toEqual({
      contract: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      to: "0xbbb",
      from: "0xAAA",
      amount: "42",
      transactionHash: "0xtx",
      logIndex: 3,
    });
  });

  it("normalizes the camelCase data shape", () => {
    expect(
      normalizeEvent({ contractAddress: "0xCC", to: "0xDD", from: "0xEE", value: "7", transactionHash: "0xh" }),
    ).toMatchObject({ contract: "0xcc", to: "0xdd", from: "0xEE", amount: "7", transactionHash: "0xh" });
  });

  it("normalizes the legacy tokenAddress/recipient/amount shape", () => {
    expect(normalizeEvent({ tokenAddress: "0xFF", recipient: "0xA0", amount: "9" })).toMatchObject({
      contract: "0xff",
      to: "0xa0",
      amount: "9",
    });
  });
});

describe("alreadySeen", () => {
  const transfer = (tx: string, log = 0, to = "0xabc") => ({ contract: "0x1", to, from: "0x2", amount: "1", transactionHash: tx, logIndex: log });

  it("returns false the first time and true on a retry of the same event", () => {
    const t = transfer("0xe2e1");
    expect(alreadySeen(t)).toBe(false);
    expect(alreadySeen(t)).toBe(true);
    expect(alreadySeen({ ...t, amount: "999" })).toBe(true); // same identity, different amount
    expect(alreadySeen(transfer("0xe2e1", 1))).toBe(false); // a different log index is a different event
  });

  it("never dedupes an event without a transaction hash", () => {
    const t = { ...transfer("0xe2e2"), transactionHash: undefined };
    expect(alreadySeen(t)).toBe(false);
    expect(alreadySeen(t)).toBe(false);
  });

  it("evicts the oldest key once 500 entries are stored", () => {
    const first = transfer("0xe2e3-first");
    expect(alreadySeen(first)).toBe(false);
    for (let i = 0; i < 500; i++) expect(alreadySeen(transfer(`0xe2e3-${i}`))).toBe(false);
    // The first key fell out of the fixed window; the newest is still remembered.
    expect(alreadySeen(transfer("0xe2e3-499"))).toBe(true);
    expect(alreadySeen(first)).toBe(false);
  });
});

describe("untimestamped legacy signatures (wave 3)", () => {
  const body = JSON.stringify({ a: 1 });

  it("rejects bare-hex when allowUntimestamped is false, accepts when true", () => {
    const bare = hmacHex(body);
    expect(verifySignature(body, bare, SECRET, undefined, NOW, { allowUntimestamped: false })).toBe(false);
    expect(verifySignature(body, `sha256=${bare}`, SECRET, undefined, NOW, { allowUntimestamped: false })).toBe(false);
    expect(verifySignature(body, bare, SECRET, undefined, NOW, { allowUntimestamped: true })).toBe(true);
    // Timestamped forms are unaffected.
    expect(verifySignature(body, sig(body), SECRET, undefined, NOW, { allowUntimestamped: false })).toBe(true);
  });
});

describe("exact-replay protection", () => {
  it("a verbatim repeat of a processed delivery is flagged; a failed one is not", () => {
    const h1 = `t=${T},v0=${hmacHex(`${T}.a`)}-replay-test-1`;
    const h2 = `t=${T},v0=${hmacHex(`${T}.b`)}-replay-test-2`;
    expect(isReplayedDelivery(h1, NOW)).toBe(false);
    markDeliveryProcessed(h1, NOW);
    expect(isReplayedDelivery(h1, NOW)).toBe(true);
    expect(isReplayedDelivery(h2, NOW)).toBe(false);
    // After the TTL the same signature is treated as a new delivery again.
    expect(isReplayedDelivery(h1, NOW + 7 * 60 * 1000)).toBe(false);
  });
});
