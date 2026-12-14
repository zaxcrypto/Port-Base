/**
 * Zero-knowledge End-to-End Encryption (E2EE) engine for Fazer Chat.
 *
 * Uses native Web Crypto (`globalThis.crypto.subtle`), works identically in modern browsers and Node 20+:
 * - Identity keys: ECDH P-256 (SPKI/JWK public key published to server; private key stays client-side).
 * - Multi-device key backup: 600,000-iteration PBKDF2-SHA-256 + AES-256-GCM wrapping the private JWK
 *   with the user's 6-digit Chat PIN. The server only ever sees ciphertext, salt, and IV.
 * - Per-conversation key: ECDH(myPriv, peerPub) -> HKDF-SHA-256 bound to `conversationId` + key version pair.
 * - Per-message encryption: AES-256-GCM with fresh 96-bit IV + AAD (`conversationId:senderId:keyPairTag`).
 */

export const DEFAULT_BACKUP_PBKDF2_ITERATIONS = 600_000;

export interface ChatIdentityKeyPair {
  publicKeyJwk: JsonWebKey;
  privateKeyJwk: JsonWebKey;
  fingerprint: string;
}

export interface EncryptedKeyBackup {
  encryptedPrivateKey: string;
  iv: string;
  salt: string;
  iterations: number;
  /**
   * 1 = legacy bare-PIN PBKDF2 wrapping (offline-crackable in hours for short PINs).
   * 2 = the KDF input is `v2 | pin | server pepper`, so no PIN guess can be tested without the
   * online, rate-limited pepper endpoint. Absent means 1, exactly as older backups were written.
   */
  kdfVersion?: 1 | 2;
}

export interface DecryptedChatPayload {
  text?: string;
  replyTo?: {
    id: string;
    senderName: string;
    text: string;
  };
  payment?: {
    amount: string;
    token: string;
    network: string;
    networkMode?: "mainnet" | "testnet";
    status: "completed" | "pending" | "claimed" | "pending_claim" | "refunded";
    txRef: string;
    explorerUrl?: string | null;
    transferId?: string;
  };
  systemCode?: "key_rotated";
}

function getSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("Web Crypto API is unavailable in this environment");
  }
  return subtle;
}

function toBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array<ArrayBuffer> {
  if (typeof Buffer !== "undefined") {
    const buf = Buffer.from(b64, "base64");
    const out = new Uint8Array(new ArrayBuffer(buf.length));
    out.set(buf);
    return out;
  }
  const binary = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function utf8(str: string): Uint8Array<ArrayBuffer> {
  const encoded = new TextEncoder().encode(str);
  const out = new Uint8Array(new ArrayBuffer(encoded.byteLength));
  out.set(encoded);
  return out;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Deterministic SHA-256 hex fingerprint of an ECDH P-256 public JWK. */
export async function fingerprintPublicKey(publicKeyJwk: JsonWebKey): Promise<string> {
  if (!publicKeyJwk.x || !publicKeyJwk.y) {
    throw new Error("Invalid ECDH P-256 public JWK");
  }
  const digest = await getSubtle().digest("SHA-256", utf8(`P-256|${publicKeyJwk.x}|${publicKeyJwk.y}`));
  return toHex(new Uint8Array(digest));
}

/** Generates a new ECDH P-256 identity keypair and its SHA-256 fingerprint. */
export async function generateIdentityKeyPair(): Promise<ChatIdentityKeyPair> {
  const subtle = getSubtle();
  const keyPair = await subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );
  const [publicKeyJwk, privateKeyJwk] = await Promise.all([
    subtle.exportKey("jwk", keyPair.publicKey),
    subtle.exportKey("jwk", keyPair.privateKey),
  ]);
  const cleanPublic: JsonWebKey = {
    kty: publicKeyJwk.kty,
    crv: publicKeyJwk.crv,
    x: publicKeyJwk.x,
    y: publicKeyJwk.y,
    ext: true,
  };
  const fingerprint = await fingerprintPublicKey(cleanPublic);
  return {
    publicKeyJwk: cleanPublic,
    privateKeyJwk,
    fingerprint,
  };
}

/**
 * Computes a symmetric 60-digit WhatsApp-style Safety Number (12 groups of 5 digits)
 * from two users' public key fingerprints so both peers can verify zero MITM.
 */
export async function computeSafetyNumber(fpA: string, fpB: string): Promise<string> {
  const [first, second] = [fpA.toLowerCase(), fpB.toLowerCase()].sort();
  const digest = new Uint8Array(await getSubtle().digest("SHA-256", utf8(`fazer-safety-v1:${first}:${second}`)));
  const digest2 = new Uint8Array(await getSubtle().digest("SHA-256", digest));
  const combined = new Uint8Array(digest.length + digest2.length);
  combined.set(digest, 0);
  combined.set(digest2, digest.length);

  const groups: string[] = [];
  for (let i = 0; i < 12; i++) {
    const offset = i * 5;
    // Combine 4 bytes into a uniform 5-digit group (00000-99999)
    const val =
      ((combined[offset]! << 24) |
        (combined[offset + 1]! << 16) |
        (combined[offset + 2]! << 8) |
        combined[offset + 3]!) >>>
      0;
    groups.push(String(val % 100_000).padStart(5, "0"));
  }
  return groups.join(" ");
}

/**
 * v2 backups mix the server-issued per-user pepper into the KDF input. The pepper is HMAC(server
 * secret, userId) fetched through a session-required endpoint hard-limited to a few requests per
 * hour, which turns PIN guessing from an offline GPU job into an online trickle the server sees.
 */
function kdfInput(pin: string, pepper?: string): string {
  return pepper ? `fazer-backup-v2|${pin}|${pepper}` : pin;
}

async function derivePinWrappingKey(pin: string, salt: Uint8Array<ArrayBuffer>, iterations: number, pepper?: string): Promise<CryptoKey> {
  const subtle = getSubtle();
  const baseKey = await subtle.importKey("raw", utf8(kdfInput(pin, pepper)), "PBKDF2", false, ["deriveKey"]);
  return subtle.deriveKey(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/**
 * Encrypts the user's private JWK client-side using their Chat PIN (PBKDF2-SHA-256 + AES-256-GCM).
 * With `pepper` the backup is v2 - the server-assisted KDF input - which every new backup should be;
 * without it the output is a legacy v1 backup, kept only so old restore paths never break.
 */
export async function wrapPrivateKeyWithPin(
  privateKeyJwk: JsonWebKey,
  pin: string,
  iterations: number = DEFAULT_BACKUP_PBKDF2_ITERATIONS,
  pepper?: string,
): Promise<EncryptedKeyBackup> {
  const salt = new Uint8Array(new ArrayBuffer(16));
  const iv = new Uint8Array(new ArrayBuffer(12));
  globalThis.crypto.getRandomValues(salt);
  globalThis.crypto.getRandomValues(iv);

  const wrappingKey = await derivePinWrappingKey(pin, salt, iterations, pepper);
  const plaintext = utf8(JSON.stringify(privateKeyJwk));
  const encrypted = await getSubtle().encrypt({ name: "AES-GCM", iv }, wrappingKey, plaintext);

  return {
    encryptedPrivateKey: toBase64(new Uint8Array(encrypted)),
    iv: toBase64(iv),
    salt: toBase64(salt),
    iterations,
    kdfVersion: pepper ? 2 : 1,
  };
}

/**
 * Decrypts a PIN-wrapped private key backup. Throws `Error("INVALID_PIN")` if the PIN is wrong.
 * v2 backups only unwrap with the same server pepper that wrapped them; v1 backups ignore it.
 */
export async function unwrapPrivateKeyWithPin(backup: EncryptedKeyBackup, pin: string, pepper?: string): Promise<JsonWebKey> {
  const salt = fromBase64(backup.salt);
  const iv = fromBase64(backup.iv);
  const ciphertext = fromBase64(backup.encryptedPrivateKey);
  const wrappingKey = await derivePinWrappingKey(pin, salt, backup.iterations, backup.kdfVersion === 2 ? pepper : undefined);

  try {
    const decrypted = await getSubtle().decrypt({ name: "AES-GCM", iv }, wrappingKey, ciphertext);
    const parsed = JSON.parse(new TextDecoder().decode(decrypted)) as JsonWebKey;
    if (!parsed || parsed.kty !== "EC" || !parsed.d) {
      throw new Error("INVALID_PIN");
    }
    return parsed;
  } catch {
    throw new Error("INVALID_PIN");
  }
}

/** Canonical symmetric key pair tag so both sender and recipient derive the identical HKDF info string. */
export function buildKeyPairTag(userA: string, verA: number, userB: string, verB: number): string {
  const pair = [
    { id: userA, ver: verA },
    { id: userB, ver: verB },
  ].sort((a, b) => a.id.localeCompare(b.id));
  return `${pair[0]!.id}:v${pair[0]!.ver}|${pair[1]!.id}:v${pair[1]!.ver}`;
}

/** Derives a conversation-bound non-extractable AES-256-GCM key via ECDH P-256 + HKDF-SHA-256. */
export async function deriveConversationKey(
  myPrivateKeyJwk: JsonWebKey,
  peerPublicKeyJwk: JsonWebKey,
  conversationId: string,
  keyPairTag: string,
): Promise<CryptoKey> {
  const subtle = getSubtle();
  const [myPrivateKey, peerPublicKey] = await Promise.all([
    subtle.importKey("jwk", myPrivateKeyJwk, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]),
    subtle.importKey("jwk", peerPublicKeyJwk, { name: "ECDH", namedCurve: "P-256" }, false, []),
  ]);

  const sharedBits = await subtle.deriveBits({ name: "ECDH", public: peerPublicKey }, myPrivateKey, 256);
  const hkdfKey = await subtle.importKey("raw", sharedBits, "HKDF", false, ["deriveKey"]);

  return subtle.deriveKey(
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

/**
 * Derives a device-local self-encryption AES-256-GCM key using the user's own ECDH P-256 identity keypair
 * for zero-knowledge pending outbox messages while waiting for a recipient's first public key.
 */
export async function deriveSelfOutboxKey(
  myPrivateKeyJwk: JsonWebKey,
  myPublicKeyJwk: JsonWebKey,
  userId: string,
): Promise<CryptoKey> {
  const subtle = getSubtle();
  const [myPrivateKey, myPublicKey] = await Promise.all([
    subtle.importKey("jwk", myPrivateKeyJwk, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]),
    subtle.importKey("jwk", myPublicKeyJwk, { name: "ECDH", namedCurve: "P-256" }, false, []),
  ]);

  const sharedBits = await subtle.deriveBits({ name: "ECDH", public: myPublicKey }, myPrivateKey, 256);
  const hkdfKey = await subtle.importKey("raw", sharedBits, "HKDF", false, ["deriveKey"]);

  return subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: utf8(`fazer-chat-outbox-v1:${userId}`),
      info: utf8("self-outbox-v1"),
    },
    hkdfKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** Encrypts a chat message payload with AES-256-GCM, a fresh 96-bit IV, and authenticated metadata (AAD). */
export async function encryptChatPayload(
  conversationKey: CryptoKey,
  payload: DecryptedChatPayload,
  aad: string,
): Promise<{ ciphertext: string; iv: string }> {
  const iv = new Uint8Array(new ArrayBuffer(12));
  globalThis.crypto.getRandomValues(iv);
  const encrypted = await getSubtle().encrypt(
    { name: "AES-GCM", iv, additionalData: utf8(aad) },
    conversationKey,
    utf8(JSON.stringify(payload)),
  );
  return {
    ciphertext: toBase64(new Uint8Array(encrypted)),
    iv: toBase64(iv),
  };
}

/** Decrypts and authenticates a chat message payload. Throws if tampered or wrong key/AAD. */
export async function decryptChatPayload(
  conversationKey: CryptoKey,
  ciphertext: string,
  iv: string,
  aad: string,
): Promise<DecryptedChatPayload> {
  const decrypted = await getSubtle().decrypt(
    { name: "AES-GCM", iv: fromBase64(iv), additionalData: utf8(aad) },
    conversationKey,
    fromBase64(ciphertext),
  );
  return JSON.parse(new TextDecoder().decode(decrypted)) as DecryptedChatPayload;
}

/**
 * The plaintext of one WebRTC signal exchanged over the call-signal route. SDP never touches the
 * server in the clear: it only exists inside these encrypted envelopes.
 */
export interface CallSignalPayload {
  type: "offer" | "answer" | "ice" | "renegotiate";
  sdp?: string;
  /** Legacy single-candidate trickle payload; `null` marks end-of-candidates. */
  candidate?: RTCIceCandidateInit | null;
  /** Batched trickle payload: every candidate gathered in one flush window. */
  candidates?: RTCIceCandidateInit[];
}

/** AAD bound to the call, the signal kind and the sender, so a signal cannot be replayed into another call. */
export function callSignalAad(callId: string, kind: string, fromUserId: string): string {
  return `fazer-call-v1:${callId}:${kind}:${fromUserId}`;
}

/** Encrypts one call signal; same AES-256-GCM envelope as chat payloads. */
export async function encryptCallSignal(
  conversationKey: CryptoKey,
  payload: CallSignalPayload,
  aad: string,
): Promise<{ ciphertext: string; iv: string }> {
  return encryptChatPayload(conversationKey, payload as unknown as DecryptedChatPayload, aad);
}

/** Decrypts one call signal. Throws if tampered or wrong key/AAD. */
export async function decryptCallSignal(
  conversationKey: CryptoKey,
  ciphertext: string,
  iv: string,
  aad: string,
): Promise<CallSignalPayload> {
  const payload = (await decryptChatPayload(conversationKey, ciphertext, iv, aad)) as unknown;
  return payload as CallSignalPayload;
}
