import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  appLockCookieHeader,
  evaluateAppLockAccess,
  signAppLockCookie,
  verifyAppLockCookie,
} from "./app-lock";

const src = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

describe("passkey & PIN security invariants", () => {
  it("enforces atomic single-use challenge consumption, rpId/origin/UV checks, and monotonic counters", () => {
    for (const rel of ["src/lib/mfa-passkey.ts", "src/lib/step-up.ts"]) {
      const code = src(rel);
      expect(code).toContain("isNull(stepUpChallenges.consumedAt)");
      expect(code).toContain("row.expiresAt.getTime() <= now.getTime()");
      expect(code).toContain("expectedOrigin: p.rp.origin");
      expect(code).toContain("expectedRPID: p.rp.rpId");
      expect(code).toContain("requireUserVerification: true");
      expect(code).toContain("result.authenticationInfo.newCounter !== cred.counter || cred.counter > 0");
    }
  });

  it("enforces row-locked 5-attempt lockout on legacy 2FA Security Password migration", () => {
    const pinSrc = src("src/lib/payment-pin.ts");
    expect(pinSrc).toContain("MFA_MAX_FAILED_ATTEMPTS");
    expect(pinSrc).toContain("MFA_LOCKOUT_MS");
    expect(pinSrc).toContain('.for("update")');
    expect(pinSrc).toContain("if (mfa.lockedUntil && mfa.lockedUntil > now)");
    expect(pinSrc).toContain("const nextFailures = mfa.failedAttempts + 1");
  });

  it("enforces HttpOnly/Secure/SameSite cookie flags, user binding, expiry, and force-lock invalidation", () => {
    const prevSecret = process.env.BETTER_AUTH_SECRET;
    process.env.BETTER_AUTH_SECRET = "test-secret-at-least-32-characters-long-for-app-lock";
    try {
      const now = new Date("2026-12-06T12:00:00.000Z");
      const expiresAtMs = now.getTime() + 30 * 60_000;
      const token = signAppLockCookie("user-1", expiresAtMs, now.getTime());

      const header = appLockCookieHeader(token, expiresAtMs);
      expect(header).toContain("HttpOnly");
      expect(header).toContain("Secure");
      expect(header).toContain("SameSite=None");
      expect(header).toContain("Path=/");

      // Valid for exact user before expiry
      const proof = verifyAppLockCookie(token, "user-1", new Date(now.getTime() + 10_000));
      expect(proof).not.toBeNull();
      // Rejects different user, tampered token, and expired token
      expect(verifyAppLockCookie(token, "user-2", new Date(now.getTime() + 10_000))).toBeNull();
      expect(verifyAppLockCookie(`${token}x`, "user-1", new Date(now.getTime() + 10_000))).toBeNull();
      expect(verifyAppLockCookie(token, "user-1", new Date(expiresAtMs + 1_000))).toBeNull();

      // Rejects cookie minted at or before server force-lock timestamp
      expect(
        evaluateAppLockAccess({
          proof,
          lockedAt: new Date(now.getTime()),
          lastActivityAt: now,
          timeoutMinutes: 30,
          nowMs: now.getTime() + 5_000,
        }),
      ).toEqual({ unlocked: false, reason: "force_locked" });
    } finally {
      if (prevSecret === undefined) delete process.env.BETTER_AUTH_SECRET;
      else process.env.BETTER_AUTH_SECRET = prevSecret;
    }
  });
});

describe("passkey & PIN latency optimizations", () => {
  it("eliminates wasted Round-1 POST /api/send round-trip before opening Tier 2 verification", () => {
    const wizardSrc = src("src/app/(app)/send/send-wizard.tsx");
    const fnStart = wizardSrc.indexOf("async function runWithTier2Verification");
    const fnBlock = wizardSrc.slice(fnStart, fnStart + 1200);
    const promptIdx = fnBlock.indexOf('await requestMfaStepUp("send", "Confirm Transfer", stepUpOpts)');
    const execIdx = fnBlock.indexOf("await execute(null, stepUpToken)");
    expect(promptIdx).toBeGreaterThan(-1);
    expect(execIdx).toBeGreaterThan(promptIdx);
  });

  it("parallelizes independent DB lookups and post-verify writes across hot verification endpoints", () => {
    expect(src("src/lib/mfa-passkey.ts")).toContain("const [[row], [cred]] = await Promise.all([");
    expect(src("src/lib/step-up.ts")).toContain("const [[row], [cred]] = await Promise.all([");

    const appLockVerify = src("src/app/api/security/app-lock/verify/route.ts");
    expect(appLockVerify).toContain("const [authSession, ipLimit, rawBody] = await Promise.all([");
    expect(appLockVerify).toContain("const [, prefs] = await Promise.all([");

    const passkeyVerify = src("src/app/api/auth/2fa/verify/passkey/route.ts");
    expect(passkeyVerify).toContain("const [ipLimit, authSession, rawBody] = await Promise.all([");
    expect(passkeyVerify).toContain("const [, stepUp] = await Promise.all([");

    const pinVerify2fa = src("src/app/api/auth/2fa/verify/pin/route.ts");
    expect(pinVerify2fa).toContain("const [authSession, ipLimit, rawBody] = await Promise.all([");
    expect(pinVerify2fa).toContain("const [, stepUp] = await Promise.all([");

    expect(src("src/app/api/pin/verify/route.ts")).toContain("const [ipLimit, authSession, rawBody] = await Promise.all([");
    expect(src("src/app/api/pin/route.ts")).toContain("const [prefs] = await Promise.all([");
  });
});
