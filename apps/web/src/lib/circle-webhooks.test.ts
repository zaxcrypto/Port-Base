import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createWebhookVerifier } from "./circle-webhooks";

function keyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return { privateKey, publicKeyB64: publicKey.export({ format: "der", type: "spki" }).toString("base64") };
}

const body = JSON.stringify({ subscriptionId: "s", notificationId: "n1", notificationType: "transactions.outbound", notification: { id: "tx-1" }, version: 2 });

describe("Circle webhook verification", () => {
  it("accepts a body signed by Circle's key for that key ID", async () => {
    const k = keyPair();
    const verify = createWebhookVerifier(async () => ({ algorithm: "ECDSA_SHA_256", publicKey: k.publicKeyB64 }));
    const signature = sign("sha256", Buffer.from(body), k.privateKey).toString("base64");
    expect(await verify({ rawBody: body, signature, keyId: "key-1" })).toBe(true);
  });

  it("rejects a tampered body, another key's signature, garbage and missing headers", async () => {
    const k = keyPair();
    const other = keyPair();
    const verify = createWebhookVerifier(async () => ({ algorithm: "ECDSA_SHA_256", publicKey: k.publicKeyB64 }));
    const signature = sign("sha256", Buffer.from(body), k.privateKey).toString("base64");
    expect(await verify({ rawBody: body.replace("tx-1", "tx-2"), signature, keyId: "key-1" })).toBe(false);
    expect(await verify({ rawBody: body, signature: sign("sha256", Buffer.from(body), other.privateKey).toString("base64"), keyId: "key-1" })).toBe(false);
    expect(await verify({ rawBody: body, signature: "bm90IGEgc2lnbmF0dXJl", keyId: "key-1" })).toBe(false);
    expect(await verify({ rawBody: body, signature: null, keyId: "key-1" })).toBe(false);
    expect(await verify({ rawBody: body, signature, keyId: null })).toBe(false);
  });

  it("rejects an unexpected algorithm, and an unknown key", async () => {
    const k = keyPair();
    const signature = sign("sha256", Buffer.from(body), k.privateKey).toString("base64");
    expect(await createWebhookVerifier(async () => ({ algorithm: "RSA", publicKey: k.publicKeyB64 }))({ rawBody: body, signature, keyId: "k" })).toBe(false);
    expect(
      await createWebhookVerifier(async () => {
        throw new Error("404");
      })({ rawBody: body, signature, keyId: "k" }),
    ).toBe(false);
  });

  it("fetches each public key once", async () => {
    const k = keyPair();
    const fetchKey = vi.fn(async () => ({ algorithm: "ECDSA_SHA_256", publicKey: k.publicKeyB64 }));
    const verify = createWebhookVerifier(fetchKey);
    const signature = sign("sha256", Buffer.from(body), k.privateKey).toString("base64");
    await verify({ rawBody: body, signature, keyId: "key-1" });
    await verify({ rawBody: body, signature, keyId: "key-1" });
    expect(fetchKey).toHaveBeenCalledTimes(1);
  });
});
