/**
 * Extension-side copy of the Fazer Chat E2EE primitives needed for call signaling.
 * The server only stores AES-GCM ciphertext. SDP and ICE plaintext never leave this file.
 */

export interface ExtensionCallKeyRecord {
  userId: string;
  keyVersion: number;
  privateKeyJwk: JsonWebKey;
  publicKeyJwk: JsonWebKey;
  fingerprint: string;
  syncedAt: number;
}

export interface CallSignalPayload {
  type: "offer" | "answer" | "ice" | "renegotiate";
  sdp?: string;
  candidate?: RTCIceCandidateInit | null;
  candidates?: RTCIceCandidateInit[];
}

export const EXTENSION_CALL_KEY_STORAGE_KEY = "fazer.call.e2eeKey.v1" as const;
export const EXTENSION_MIC_PERMISSION_STORAGE_KEY = "fazer.extensionMicPermission.v1" as const;
export const EXTENSION_CALL_OWNER_STORAGE_KEY = "fazer.call.extensionOwner.v1" as const;
export const EXTENSION_OFFSCREEN_OWNER_SESSION_KEY = "fazer.offscreenCallOwner.v1" as const;
export const EXTENSION_CALL_OWNER_EVENT = "fazer:extension-call-owner" as const;
export const EXTENSION_CALL_OWNER_MESSAGE = "fazer/extension-call-owner" as const;

function subtle(): SubtleCrypto {
  const api = globalThis.crypto?.subtle;
  if (!api) throw new Error("Web Crypto API is unavailable");
  return api;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

function utf8(value: string): Uint8Array<ArrayBuffer> {
  const encoded = new TextEncoder().encode(value);
  const out = new Uint8Array(new ArrayBuffer(encoded.byteLength));
  out.set(encoded);
  return out;
}

/** Canonical pair tag, identical to apps/web/src/lib/chat-crypto.ts. */
export function buildKeyPairTag(userA: string, verA: number, userB: string, verB: number): string {
  const pair = [
    { id: userA, ver: verA },
    { id: userB, ver: verB },
  ].sort((a, b) => a.id.localeCompare(b.id));
  return `${pair[0]!.id}:v${pair[0]!.ver}|${pair[1]!.id}:v${pair[1]!.ver}`;
}

/** Derives the same conversation-bound AES-256-GCM key as the web app. */
export async function deriveConversationKey(
  myPrivateKeyJwk: JsonWebKey,
  peerPublicKeyJwk: JsonWebKey,
  conversationId: string,
  keyPairTag: string,
): Promise<CryptoKey> {
  const api = subtle();
  const [myPrivateKey, peerPublicKey] = await Promise.all([
    api.importKey("jwk", myPrivateKeyJwk, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]),
    api.importKey("jwk", peerPublicKeyJwk, { name: "ECDH", namedCurve: "P-256" }, false, []),
  ]);
  const sharedBits = await api.deriveBits({ name: "ECDH", public: peerPublicKey }, myPrivateKey, 256);
  const hkdfKey = await api.importKey("raw", sharedBits, "HKDF", false, ["deriveKey"]);
  return api.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: utf8(`fazer-chat-v1:${conversationId}`),
      info: utf8(keyPairTag),
    },
    hkdfKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** AAD bound to the call, signal kind, and sender, identical to the web protocol. */
export function callSignalAad(callId: string, kind: string, fromUserId: string): string {
  return `fazer-call-v1:${callId}:${kind}:${fromUserId}`;
}

async function encryptPayload(
  key: CryptoKey,
  payload: unknown,
  aad: string,
): Promise<{ ciphertext: string; iv: string }> {
  const iv = new Uint8Array(new ArrayBuffer(12));
  globalThis.crypto.getRandomValues(iv);
  const encrypted = await subtle().encrypt(
    { name: "AES-GCM", iv, additionalData: utf8(aad) },
    key,
    utf8(JSON.stringify(payload)),
  );
  return { ciphertext: toBase64(new Uint8Array(encrypted)), iv: toBase64(iv) };
}

async function decryptPayload(key: CryptoKey, ciphertext: string, iv: string, aad: string): Promise<unknown> {
  const decrypted = await subtle().decrypt(
    { name: "AES-GCM", iv: fromBase64(iv), additionalData: utf8(aad) },
    key,
    fromBase64(ciphertext),
  );
  return JSON.parse(new TextDecoder().decode(decrypted)) as unknown;
}

export async function encryptCallSignal(
  key: CryptoKey,
  payload: CallSignalPayload,
  aad: string,
): Promise<{ ciphertext: string; iv: string }> {
  return encryptPayload(key, payload, aad);
}

export async function decryptCallSignal(
  key: CryptoKey,
  ciphertext: string,
  iv: string,
  aad: string,
): Promise<CallSignalPayload> {
  return (await decryptPayload(key, ciphertext, iv, aad)) as CallSignalPayload;
}

/** Validates the mirrored unlocked identity key without leaking or mutating key material. */
export function asExtensionCallKeyRecord(value: unknown): ExtensionCallKeyRecord | null {
  if (typeof value !== "object" || value === null) return null;
  const input = value as Record<string, unknown>;
  const privateKey = input.privateKeyJwk as JsonWebKey | undefined;
  const publicKey = input.publicKeyJwk as JsonWebKey | undefined;
  if (
    typeof input.userId !== "string" ||
    input.userId.length === 0 ||
    typeof input.keyVersion !== "number" ||
    !Number.isInteger(input.keyVersion) ||
    input.keyVersion <= 0 ||
    typeof input.fingerprint !== "string" ||
    !/^[0-9a-f]{64}$/i.test(input.fingerprint) ||
    typeof input.syncedAt !== "number" ||
    !Number.isFinite(input.syncedAt) ||
    !privateKey ||
    privateKey.kty !== "EC" ||
    privateKey.crv !== "P-256" ||
    typeof privateKey.d !== "string" ||
    !publicKey ||
    publicKey.kty !== "EC" ||
    publicKey.crv !== "P-256" ||
    typeof publicKey.x !== "string" ||
    typeof publicKey.y !== "string"
  ) {
    return null;
  }
  return {
    userId: input.userId,
    keyVersion: input.keyVersion,
    privateKeyJwk: privateKey,
    publicKeyJwk: publicKey,
    fingerprint: input.fingerprint,
    syncedAt: input.syncedAt,
  };
}

/** True when this mirrored key can decrypt the callee side of the supplied call row. */
export function keyMatchesCalleeCall(
  key: ExtensionCallKeyRecord,
  call: { calleeId: string; calleeKeyVersion: number },
): boolean {
  return key.userId === call.calleeId && key.keyVersion === call.calleeKeyVersion;
}
