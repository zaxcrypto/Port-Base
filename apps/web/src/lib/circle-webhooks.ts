import { createPublicKey, verify, type KeyObject } from "node:crypto";

/**
 * Circle signs each webhook with ECDSA over SHA-256 of the raw body: X-Circle-Signature is the base64
 * DER signature and X-Circle-Key-Id names the public key (GET /v2/notifications/publicKey/{id}).
 * A webhook only ever triggers a re-check against Circle and the chain, so this is defence in depth.
 *
 * DoS hardening: the key ID is attacker-controlled, so a bare cache here would let anyone turn the
 * webhook into an outbound-fetch amplifier against Circle's API (one POST with a fresh random key ID
 * = one server-side API call, burning the deployment's Circle rate budget). Three bounds apply:
 * failed lookups are negatively cached for NEGATIVE_CACHE_TTL_MS, concurrent requests for the same
 * key share one in-flight fetch, and both caches are size-capped with simple eviction.
 */

export type FetchPublicKey = (keyId: string) => Promise<{ algorithm: string; publicKey: string }>;

/** How long a failed key lookup suppresses further outbound fetches for the same key ID. */
export const KEY_NEGATIVE_CACHE_TTL_MS = 5 * 60_000;
/** Highest number of cached public keys per verifier; Circle rotates a handful at most. */
export const KEY_CACHE_MAX = 512;
/** Highest number of negatively cached key IDs per verifier. */
export const NEGATIVE_CACHE_MAX = 1024;

export function createWebhookVerifier(fetchKey: FetchPublicKey) {
  const keys = new Map<string, KeyObject>();
  const negative = new Map<string, number>();
  const inFlight = new Map<string, Promise<KeyObject | null>>();

  const evictOldest = <T>(map: Map<string, T>, max: number) => {
    while (map.size >= max) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  };

  async function loadKey(keyId: string): Promise<KeyObject | null> {
    const cached = keys.get(keyId);
    if (cached) return cached;
    const failedAt = negative.get(keyId);
    if (failedAt !== undefined) {
      if (Date.now() - failedAt < KEY_NEGATIVE_CACHE_TTL_MS) return null;
      negative.delete(keyId);
    }
    const pending = inFlight.get(keyId);
    if (pending) return pending;

    const flight = (async (): Promise<KeyObject | null> => {
      try {
        const fetched = await fetchKey(keyId);
        if (fetched.algorithm !== "ECDSA_SHA_256") {
          evictOldest(negative, NEGATIVE_CACHE_MAX);
          negative.set(keyId, Date.now());
          return null;
        }
        const key = createPublicKey({ key: Buffer.from(fetched.publicKey, "base64"), format: "der", type: "spki" });
        evictOldest(keys, KEY_CACHE_MAX);
        keys.set(keyId, key);
        return key;
      } catch {
        evictOldest(negative, NEGATIVE_CACHE_MAX);
        negative.set(keyId, Date.now());
        return null;
      } finally {
        inFlight.delete(keyId);
      }
    })();
    inFlight.set(keyId, flight);
    return flight;
  }

  async function verifyWebhookFn(p: { rawBody: string; signature: string | null; keyId: string | null }): Promise<boolean> {
    if (!p.signature || !p.keyId || !/^[\w-]{1,100}$/.test(p.keyId)) return false;
    try {
      const key = await loadKey(p.keyId);
      if (!key) return false;
      return verify("sha256", Buffer.from(p.rawBody), key, Buffer.from(p.signature, "base64"));
    } catch {
      return false;
    }
  }

  /** Test hook: bounds on the internal caches, so a key flood can never grow memory without limit. */
  const verifyWebhook = Object.assign(verifyWebhookFn, {
    cacheSize: () => keys.size + negative.size,
  });
  return verifyWebhook;
}

/** Circle's public-key lookup for Wallets notifications. */
export function circlePublicKeyFetcher(
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
  apiBaseUrl: "https://api.circle.com" = "https://api.circle.com",
): FetchPublicKey {
  return async (keyId) => {
    const res = await fetchImpl(`${apiBaseUrl}/v2/notifications/publicKey/${encodeURIComponent(keyId)}`, {
    signal: AbortSignal.timeout(10_000),
      headers: { authorization: `Bearer ${apiKey}`, accept: "application/json" },
    });
    if (!res.ok) throw new Error(`Circle public key lookup failed: HTTP ${res.status}`);
    const { data } = (await res.json()) as { data?: { algorithm?: string; publicKey?: string } };
    if (!data?.algorithm || !data.publicKey) throw new Error("Circle returned no public key");
    return { algorithm: data.algorithm, publicKey: data.publicKey };
  };
}
