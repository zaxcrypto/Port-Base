import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";

/**
 * A software passkey for tests: a real P-256 key that produces real WebAuthn assertions, so the
 * server's verification runs exactly as it would against a phone or security key.
 */

const b64url = (b: Buffer | Uint8Array) => Buffer.from(b).toString("base64url");

/** COSE EC2 public key (kty 2, alg -7 ES256, crv 1 P-256) encoded as CBOR by hand. */
function coseKey(x: Buffer, y: Buffer): Buffer {
  return Buffer.concat([
    Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]),
    x,
    Buffer.from([0x22, 0x58, 0x20]),
    y,
  ]);
}

export interface SoftPasskey {
  credentialId: string;
  /** Base64 of the COSE key, as Better Auth's passkey plugin stores it. */
  publicKeyBase64: string;
  assert(p: {
    challenge: string;
    origin: string;
    rpId: string;
    counter?: number;
    userVerified?: boolean;
    type?: string;
  }): string;
}

export function softPasskey(): SoftPasskey {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const x = Buffer.from(jwk.x!, "base64url");
  const y = Buffer.from(jwk.y!, "base64url");
  const credentialId = b64url(randomBytes(16));

  return {
    credentialId,
    publicKeyBase64: coseKey(x, y).toString("base64"),
    assert({ challenge, origin, rpId, counter = 1, userVerified = true, type = "webauthn.get" }) {
      return assertion(privateKey, credentialId, { challenge, origin, rpId, counter, userVerified, type });
    },
  };
}

function assertion(
  key: KeyObject,
  credentialId: string,
  p: { challenge: string; origin: string; rpId: string; counter: number; userVerified: boolean; type: string },
): string {
  const clientDataJSON = Buffer.from(JSON.stringify({ type: p.type, challenge: p.challenge, origin: p.origin, crossOrigin: false }));
  const flags = 0x01 | (p.userVerified ? 0x04 : 0); // user present, optionally user verified
  const counter = Buffer.alloc(4);
  counter.writeUInt32BE(p.counter);
  const authenticatorData = Buffer.concat([createHash("sha256").update(p.rpId).digest(), Buffer.from([flags]), counter]);
  const signature = sign("sha256", Buffer.concat([authenticatorData, createHash("sha256").update(clientDataJSON).digest()]), key);

  return JSON.stringify({
    id: credentialId,
    rawId: credentialId,
    type: "public-key",
    response: {
      clientDataJSON: b64url(clientDataJSON),
      authenticatorData: b64url(authenticatorData),
      signature: b64url(signature),
    },
    clientExtensionResults: {},
    authenticatorAttachment: "platform",
  });
}
