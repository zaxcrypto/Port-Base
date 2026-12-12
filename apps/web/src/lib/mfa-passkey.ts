import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
  type AuthenticationResponseJSON,
} from "@simplewebauthn/server";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "@/db/client";
import { passkeys, stepUpChallenges } from "@/db/schema";
import type { StepUpRp } from "./step-up";

const MFA_PASSKEY_TTL_MS = 3 * 60 * 1000;
type AuthenticatorTransport = "ble" | "cable" | "hybrid" | "internal" | "nfc" | "smart-card" | "usb";

function mfaPasskeyActionHash(mode: "login" | "step-up", actionScope?: string): string {
  return createHash("sha256")
    .update(`mfa-passkey|${mode}|${actionScope ?? "login"}`)
    .digest("hex");
}

const assertionSchema = z.object({
  id: z.string().min(1),
  rawId: z.string().min(1),
  type: z.literal("public-key"),
  response: z.object({
    clientDataJSON: z.string().min(1),
    authenticatorData: z.string().min(1),
    signature: z.string().min(1),
    userHandle: z.string().optional(),
  }),
  clientExtensionResults: z.record(z.string(), z.unknown()).default({}),
  authenticatorAttachment: z.enum(["platform", "cross-platform"]).optional(),
});

function readChallenge(clientDataJSON: string): string | null {
  try {
    const parsed = JSON.parse(Buffer.from(clientDataJSON, "base64url").toString("utf8")) as { challenge?: unknown };
    return typeof parsed.challenge === "string" && parsed.challenge.length > 0 ? parsed.challenge : null;
  } catch {
    return null;
  }
}

const sameHex = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export async function createMfaPasskeyChallenge(
  database: Database,
  p: { userId: string; mode: "login" | "step-up"; actionScope?: string; rp: StepUpRp; now?: Date },
) {
  const now = p.now ?? new Date();
  const creds = await database
    .select({ id: passkeys.credentialID, transports: passkeys.transports })
    .from(passkeys)
    .where(eq(passkeys.userId, p.userId));
  if (creds.length === 0) return { ok: false, reason: "no_passkey" } as const;

  const options = await generateAuthenticationOptions({
    rpID: p.rp.rpId,
    challenge: randomBytes(32),
    userVerification: "required",
    timeout: MFA_PASSKEY_TTL_MS,
    allowCredentials: creds.map((c) => ({
      id: c.id,
      transports: c.transports ? (c.transports.split(",").filter(Boolean) as AuthenticatorTransport[]) : undefined,
    })),
  });

  await database.insert(stepUpChallenges).values({
    userId: p.userId,
    challenge: options.challenge,
    actionHash: mfaPasskeyActionHash(p.mode, p.actionScope),
    createdAt: now,
    expiresAt: new Date(now.getTime() + MFA_PASSKEY_TTL_MS),
  });
  return { ok: true, options: { ...options, hints: ["client-device"] as const } } as const;
}

export async function verifyMfaPasskeyAssertion(
  database: Database,
  p: {
    userId: string;
    mode: "login" | "step-up";
    actionScope?: string;
    assertion: string | Record<string, unknown>;
    rp: StepUpRp;
    now?: Date;
  },
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const now = p.now ?? new Date();
  let response: AuthenticationResponseJSON;
  try {
    const raw = typeof p.assertion === "string" ? JSON.parse(p.assertion) : p.assertion;
    response = assertionSchema.parse(raw) as AuthenticationResponseJSON;
  } catch {
    return { ok: false, reason: "malformed" };
  }

  const challenge = readChallenge(response.response.clientDataJSON);
  if (!challenge) return { ok: false, reason: "malformed" };

  // Atomically consume the single-use challenge and fetch the user's matching passkey credential
  // in parallel (cuts a full DB round-trip while preserving atomic replay protection).
  const [[row], [cred]] = await Promise.all([
    database
      .update(stepUpChallenges)
      .set({ consumedAt: now })
      .where(
        and(
          eq(stepUpChallenges.userId, p.userId),
          eq(stepUpChallenges.challenge, challenge),
          isNull(stepUpChallenges.consumedAt),
        ),
      )
      .returning(),
    database
      .select()
      .from(passkeys)
      .where(and(eq(passkeys.userId, p.userId), eq(passkeys.credentialID, response.id))),
  ]);
  if (!row) return { ok: false, reason: "no_challenge" };
  if (row.expiresAt.getTime() <= now.getTime()) return { ok: false, reason: "expired" };
  if (!sameHex(row.actionHash, mfaPasskeyActionHash(p.mode, p.actionScope))) {
    return { ok: false, reason: "action_mismatch" };
  }
  if (!cred) return { ok: false, reason: "unknown_credential" };

  try {
    const result = await verifyAuthenticationResponse({
      response,
      expectedChallenge: row.challenge,
      expectedOrigin: p.rp.origin,
      expectedRPID: p.rp.rpId,
      requireUserVerification: true,
      credential: {
        id: cred.credentialID,
        publicKey: new Uint8Array(Buffer.from(cred.publicKey, "base64")),
        counter: cred.counter,
        transports: cred.transports ? (cred.transports.split(",").filter(Boolean) as AuthenticatorTransport[]) : undefined,
      },
    });
    if (!result.verified) return { ok: false, reason: "invalid_signature" };
    // Platform authenticators (Windows Hello, Touch ID, iCloud Keychain) commonly report counter 0
    // on every assertion; skip the no-op DB write when counter stays 0, always persist monotonic increments.
    if (result.authenticationInfo.newCounter !== cred.counter || cred.counter > 0) {
      await database
        .update(passkeys)
        .set({ counter: result.authenticationInfo.newCounter })
        .where(eq(passkeys.id, cred.id));
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: "invalid_signature" };
  }
}
