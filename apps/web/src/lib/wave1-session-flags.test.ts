import { describe, expect, it } from "vitest";
import type { Database } from "@/db/client";
import { sessionMfaVerificationFlags } from "./mfa";

/**
 * Wave 1 - H-1: session minting must fail closed when the 2FA/2SV policy reads error, never
 * minting mfaVerified/twoStepVerified true on a degraded read.
 */

function dbWith({ mfaEnabled, twoStepEnabled, failMfa = false, failTwoStep = false }: {
  mfaEnabled: boolean;
  twoStepEnabled: boolean;
  failMfa?: boolean;
  failTwoStep?: boolean;
}): Database {
  let selectCalls = 0;
  return {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            selectCalls += 1;
            const isMfa = selectCalls === 1;
            if (isMfa && failMfa) throw new Error("db down");
            if (!isMfa && failTwoStep) throw new Error("db down");
            return [{ enabled: isMfa ? mfaEnabled : twoStepEnabled, passwordHash: isMfa ? null : twoStepEnabled ? "hash" : null }];
          },
        }),
      }),
    }),
  } as unknown as Database;
}

describe("sessionMfaVerificationFlags", () => {
  it("mints verified flags only when the user really has no 2FA/2SV", async () => {
    const flags = await sessionMfaVerificationFlags(dbWith({ mfaEnabled: false, twoStepEnabled: false }), "u1");
    expect(flags).toEqual({ mfaVerified: true, twoStepVerified: true });
  });

  it("marks unverified when the policies are enabled", async () => {
    const flags = await sessionMfaVerificationFlags(dbWith({ mfaEnabled: true, twoStepEnabled: true }), "u1");
    expect(flags).toEqual({ mfaVerified: false, twoStepVerified: false });
  });

  it("fails closed when the MFA read rejects", async () => {
    const flags = await sessionMfaVerificationFlags(dbWith({ mfaEnabled: false, twoStepEnabled: false, failMfa: true }), "u1");
    expect(flags.mfaVerified).toBe(false);
    expect(flags.twoStepVerified).toBe(true);
  });

  it("fails closed when the 2SV read rejects", async () => {
    const flags = await sessionMfaVerificationFlags(dbWith({ mfaEnabled: true, twoStepEnabled: false, failTwoStep: true }), "u1");
    expect(flags.mfaVerified).toBe(false);
    expect(flags.twoStepVerified).toBe(false);
  });

  it("fails closed when both reads reject", async () => {
    const flags = await sessionMfaVerificationFlags(
      dbWith({ mfaEnabled: false, twoStepEnabled: false, failMfa: true, failTwoStep: true }),
      "u1",
    );
    expect(flags).toEqual({ mfaVerified: false, twoStepVerified: false });
  });
});
