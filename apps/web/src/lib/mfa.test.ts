import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  base32Decode,
  base32Encode,
  buildTotpUri,
  computeTotpCode,
  currentTotpStep,
  decryptTotpSecret,
  encryptTotpSecret,
  generateRecoveryCodes,
  generateTotpSecret,
  hashMfaPassword,
  hashRecoveryCode,
  meMfaSummaryFromRow,
  MFA_RECOVERY_CODE_COUNT,
  MFA_STEP_UP_TTL_MS,
  resolveMfaEncryptionKey,
  validateMfaPassword,
  verifyMfaPasswordHash,
  verifyRecoveryCodeHash,
  verifyTotpCode,
} from "./mfa";
import {
  DEFAULT_QUOTE_TTL_MS,
  isQuoteSpikeWithinTolerance,
  signActionQuoteToken,
  verifyActionQuoteToken,
} from "./gas-oracle";
import { dedupedJson, dedupedJsonMeta, resetSharedFetchForTest } from "./api/shared-fetch";
import { toSession } from "./session-state";
import { resolveEnrolledMfaMethods } from "./use-two-factor-status";

describe("2FA TOTP (RFC 6238)", () => {
  it("matches RFC 6238 SHA-1 test vector for 12345678901234567890 at t=59s", () => {
    // RFC 6238 Appendix B: ASCII "12345678901234567890" -> Base32 GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ
    // At T=59s (step=1), 8-digit SHA-1 TOTP is 94287082, so 6-digit is 287082.
    const secret = base32Encode(Buffer.from("12345678901234567890", "ascii"));
    expect(secret).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(base32Decode(secret).toString("ascii")).toBe("12345678901234567890");
    expect(computeTotpCode(secret, 1n)).toBe("287082");
  });

  it("generates valid base32 secrets and otpauth URIs", () => {
    const secret = generateTotpSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    const uri = buildTotpUri({ secret, accountName: "@satoshi" });
    expect(uri).toContain("otpauth://totp/Fazer:%40satoshi");
    expect(uri).toContain(`secret=${secret}`);
    expect(uri).toContain("issuer=Fazer");
  });

  it("accepts +/- 1 step clock skew and rejects invalid or replayed codes", () => {
    const secret = generateTotpSecret();
    const now = new Date("2026-11-24T12:00:00Z");
    const step = currentTotpStep(now);

    const prevCode = computeTotpCode(secret, step - 1n);
    const currCode = computeTotpCode(secret, step);
    const nextCode = computeTotpCode(secret, step + 1n);
    const farCode = computeTotpCode(secret, step + 3n);

    expect(verifyTotpCode(secret, prevCode, { now })).toEqual({ ok: true, step: step - 1n });
    expect(verifyTotpCode(secret, currCode, { now })).toEqual({ ok: true, step });
    expect(verifyTotpCode(secret, nextCode, { now })).toEqual({ ok: true, step: step + 1n });
    expect(verifyTotpCode(secret, farCode, { now })).toEqual({ ok: false, reason: "invalid" });
    expect(verifyTotpCode(secret, "abcdef", { now })).toEqual({ ok: false, reason: "invalid" });

    // Strict replay protection: reusing the same or older step is rejected
    expect(verifyTotpCode(secret, currCode, { now, lastStep: step })).toEqual({ ok: false, reason: "replayed" });
    expect(verifyTotpCode(secret, prevCode, { now, lastStep: step })).toEqual({ ok: false, reason: "replayed" });
    expect(verifyTotpCode(secret, nextCode, { now, lastStep: step })).toEqual({ ok: true, step: step + 1n });
  });
});

describe("2FA AES-256-GCM Secret Encryption", () => {
  it("encrypts with random IVs and round-trips cleanly", () => {
    const key = resolveMfaEncryptionKey({ MFA_ENCRYPTION_KEY: "a".repeat(64) });
    const secret = generateTotpSecret();
    const enc1 = encryptTotpSecret(secret, key);
    const enc2 = encryptTotpSecret(secret, key);

    expect(enc1).not.toBe(enc2);
    expect(enc1.startsWith("v1:")).toBe(true);
    expect(decryptTotpSecret(enc1, key)).toBe(secret);
    expect(decryptTotpSecret(enc2, key)).toBe(secret);
  });

  it("rejects tampered ciphertext or wrong key and fails closed without secrets", () => {
    const key1 = resolveMfaEncryptionKey({ MFA_ENCRYPTION_KEY: "1".repeat(64) });
    const key2 = resolveMfaEncryptionKey({ MFA_ENCRYPTION_KEY: "2".repeat(64) });
    const enc = encryptTotpSecret("JBSWY3DPEHPK3PXP", key1);

    expect(() => decryptTotpSecret(enc, key2)).toThrow();
    expect(() => decryptTotpSecret(enc.slice(0, -2) + "AA", key1)).toThrow();
    expect(() => resolveMfaEncryptionKey({})).toThrow();

    // Derives deterministic HKDF key from BETTER_AUTH_SECRET when MFA_ENCRYPTION_KEY is unset
    const derived = resolveMfaEncryptionKey({ BETTER_AUTH_SECRET: "x".repeat(48) });
    expect(derived.length).toBe(32);
  });
});

describe("meMfaSummaryFromRow", () => {
  const baseRow = {
    enabled: true,
    totpSecretEnc: "v1:abc",
    totpVerifiedAt: new Date(),
    securityPasswordHash: "scrypt:xyz",
    requireInternal2fa: true,
  } as Parameters<typeof meMfaSummaryFromRow>[0];

  it("mirrors getMfaStatus fields /api/me reads, from the row plus known approval facts", () => {
    expect(meMfaSummaryFromRow(baseRow, { hasPasskey: true, hasPin: true })).toEqual({
      enabled: true,
      totpConfigured: true,
      hasPasskey: true,
      hasPin: true,
      hasSecurityPassword: false,
      requireInternal2fa: true,
    });
  });

  it("counts a security password only when no PIN shadows it, and survives a missing row", () => {
    expect(meMfaSummaryFromRow(baseRow, { hasPasskey: false, hasPin: false }).hasSecurityPassword).toBe(true);
    const empty = meMfaSummaryFromRow(undefined, { hasPasskey: false, hasPin: false });
    expect(empty).toEqual({
      enabled: false,
      totpConfigured: false,
      hasPasskey: false,
      hasPin: false,
      hasSecurityPassword: false,
      requireInternal2fa: false,
    });
  });
});

describe("2FA Security Password & Recovery Codes", () => {
  it("enforces min length and hashes/verifies security passwords via scrypt", async () => {
    expect(validateMfaPassword("short")).not.toBeNull();
    expect(validateMfaPassword("strong-pass-2026")).toBeNull();

    const hash = await hashMfaPassword("strong-pass-2026");
    expect(hash).not.toContain("strong-pass-2026");
    expect(await verifyMfaPasswordHash("strong-pass-2026", hash)).toBe(true);
    expect(await verifyMfaPasswordHash("wrong-pass-2026", hash)).toBe(false);
  });

  it("generates 8 formatted recovery codes and verifies salted scrypt hashes", () => {
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(MFA_RECOVERY_CODE_COUNT);
    for (const code of codes) {
      expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    }
    const salt = "0123456789abcdef0123456789abcdef";
    const h = hashRecoveryCode(codes[0], salt);
    expect(verifyRecoveryCodeHash(codes[0], salt, h)).toBe(true);
    expect(verifyRecoveryCodeHash(codes[0].toLowerCase().replace("-", ""), salt, h)).toBe(true);
    expect(verifyRecoveryCodeHash("AAAA-BBBB", salt, h)).toBe(false);
  });
});

describe("2FA Login Hard Gate & Outbound Guard Wiring", () => {
  it("parses 403 MFA_REQUIRED from /api/me into mfa-required session state", () => {
    const s = toSession(403, {
      error: { code: "MFA_REQUIRED", message: "Two-factor authentication is required" },
      mfaRequired: true,
      methods: { totp: true, passkey: true, password: false },
    });
    expect(s).toEqual({
      status: "mfa-required",
      methods: { totp: true, passkey: true, password: false },
    });
  });

  it("enforces step-up verification on every Tier 2 outbound fund & Tier 3 high-risk security route (Tier 1 self-moves stay zero-friction)", () => {
    const routes = [
      "src/app/api/send/route.ts",
      "src/app/api/send/crypto/route.ts",
      "src/app/api/send/fazer/route.ts",
      "src/app/api/bridge/burn/route.ts",
      "src/app/api/gateway/mint/route.ts",
      "src/app/api/settings/route.ts",
      "src/app/api/passkey/grant/route.ts",
      "src/app/api/auth/2fa/disable/route.ts",
      "src/app/api/auth/2fa/security-password/route.ts",
      "src/app/api/auth/2fa/recovery-codes/regenerate/route.ts",
    ];
    for (const rel of routes) {
      const src = readFileSync(resolve(process.cwd(), rel), "utf8");
      // Outbound routes call verifyTwoFactorStepUp so the consumed token's method can stand in for
      // the payment approval; security routes use the requireTwoFactorStepUp wrapper. Either is the guard.
      expect(src, `${rel} must enforce a 2FA step-up guard`).toMatch(/(?:require|verify)TwoFactorStepUp/);
    }
    // Tier 1 Vault/Gateway deposit is strictly a self-move (own wallet -> own Gateway) with zero auth friction.
    const gwDepositSrc = readFileSync(resolve(process.cwd(), "src/app/api/gateway/deposit/route.ts"), "utf8");
    expect(gwDepositSrc).not.toContain("verifyTwoFactorStepUp");
    expect(gwDepositSrc).toContain('scope: "internal"');
  });

  it("wires Fomo-style MfaLockGate, MfaStepUpHost, and FAZER_WIZARD TwoFactorWizard", () => {
    const sessionSrc = readFileSync(resolve(process.cwd(), "src/components/session.tsx"), "utf8");
    expect(sessionSrc).toContain("MfaLockGate");
    expect(sessionSrc).toContain("MfaStepUpHost");

    const lockGateSrc = readFileSync(resolve(process.cwd(), "src/components/mfa-lock-gate.tsx"), "utf8");
    expect(lockGateSrc).toContain("Verify your identity to continue");
    expect(lockGateSrc).toContain("Verify with Google Authenticator");
    expect(lockGateSrc).toContain("Verify with Security Password");
    expect(lockGateSrc).toContain("Use a recovery code");
    expect(lockGateSrc).toContain("Verify another way");
    expect(lockGateSrc).toContain("initialMfaMethodView");

    const stepUpModalSrc = readFileSync(resolve(process.cwd(), "src/components/mfa-step-up-modal.tsx"), "utf8");
    expect(stepUpModalSrc).toContain("Verify with Google Authenticator");
    expect(stepUpModalSrc).toContain("Verify with Security Password");
    expect(stepUpModalSrc).toContain("Verify another way");
    expect(stepUpModalSrc).toContain("initialMfaMethodView");
    expect(stepUpModalSrc).toContain("getCachedTwoFactorStatus");

    const wizardSrc = readFileSync(resolve(process.cwd(), "src/features/profile/two-factor-wizard.tsx"), "utf8");
    expect(wizardSrc).toContain("ProfileWizardSheet");
    expect(wizardSrc).toContain("isUserVerifyingPlatformAuthenticatorAvailable");
    expect(wizardSrc).toContain("I saved my recovery codes");

    const privacySrc = readFileSync(resolve(process.cwd(), "src/features/profile/privacy-wizard.tsx"), "utf8");
    expect(privacySrc).toContain("TwoFactorWizard");
    expect(privacySrc).toContain("useTwoFactorStatus");
    expect(privacySrc).toContain("Two-Factor Auth (2FA)");
    expect(privacySrc).toContain("Enabled");
    expect(privacySrc).toContain("Manage");
    expect(privacySrc).toContain("Set up");

    // Unified Settings -> Limits & Approvals entry point uses the exact same shared hook & wizard
    const settingsSrc = readFileSync(resolve(process.cwd(), "src/app/(app)/settings/security-settings.tsx"), "utf8");
    expect(settingsSrc).toContain("<TwoFactorRow />");

    const rowSrc = readFileSync(resolve(process.cwd(), "src/app/(app)/settings/two-factor-row.tsx"), "utf8");
    expect(rowSrc).toContain("useTwoFactorStatus");
    expect(rowSrc).toContain("TwoFactorWizard");
    expect(rowSrc).toContain("Two-Factor Auth (2FA)");
    expect(rowSrc).toContain("Enabled");
    expect(rowSrc).toContain("Manage");
    expect(rowSrc).toContain("Set up");

    // Z-index hierarchy: PrivacyWizard (z-50) < QuickSettingsDrawer (z-[110]) < TwoFactorWizard (z-[130]) < MfaStepUpModal (z-[150])
    expect(wizardSrc).toContain('zIndex="z-[130]"');
    expect(wizardSrc).toContain("notifyTwoFactorStatusChanged");
    expect(wizardSrc).toContain("Require 2FA for internal activities");
    expect(rowSrc).toContain("Require 2FA for internal activities");

    // 3-Tier enforcement matrix (Tier 1 self-moves zero-friction; Tier 2 external outbound Passkey/PIN only)
    const sendCryptoSrc = readFileSync(resolve(process.cwd(), "src/app/api/send/crypto/route.ts"), "utf8");
    expect(sendCryptoSrc).not.toContain("isInternal: true");
    const sendFazerSrc = readFileSync(resolve(process.cwd(), "src/app/api/send/fazer/route.ts"), "utf8");
    expect(sendFazerSrc).toContain("isInternal: true");
    const sendSocialSrc = readFileSync(resolve(process.cwd(), "src/app/api/send/route.ts"), "utf8");
    expect(sendSocialSrc).toContain("isInternal: true");
    const bridgeBurnSrc = readFileSync(resolve(process.cwd(), "src/app/api/bridge/burn/route.ts"), "utf8");
    expect(bridgeBurnSrc).toContain("const isExternalRecipient = recipient.toLowerCase() !== destWallet.address.toLowerCase()");
    expect(bridgeBurnSrc).toContain("isExternalRecipient");
    expect(bridgeBurnSrc).toContain("QUOTE_UPDATED");
    const gwDepositSrc = readFileSync(resolve(process.cwd(), "src/app/api/gateway/deposit/route.ts"), "utf8");
    expect(gwDepositSrc).toContain('scope: "internal"');
    const gwMintSrc = readFileSync(resolve(process.cwd(), "src/app/api/gateway/mint/route.ts"), "utf8");
    expect(gwMintSrc).toContain("const isExternalRecipient = recipient.toLowerCase() !== ownDestAddress.toLowerCase()");
    const internalPolicySrc = readFileSync(resolve(process.cwd(), "src/app/api/auth/2fa/internal-policy/route.ts"), "utf8");
    expect(internalPolicySrc).toContain("requireTwoFactorStepUp");
  });

  it("enforces the strict TOTP step-up ban: rejected on Tier 2 outbound AND Tier 3 security-posture scopes alike", async () => {
    const { isStepUpMethodAllowedForScope, isTier2PaymentScope } = await import("./mfa");
    for (const scope of ["send", "bridge", "gateway"] as const) {
      expect(isTier2PaymentScope(scope)).toBe(true);
      expect(isStepUpMethodAllowedForScope(scope, "totp")).toBe(false);
      expect(isStepUpMethodAllowedForScope(scope, "passkey")).toBe(true);
      expect(isStepUpMethodAllowedForScope(scope, "pin")).toBe(true);
    }
    for (const scope of ["settings", "security", "2fa_manage"] as const) {
      expect(isTier2PaymentScope(scope)).toBe(false);
      // A synchronized-secret factor alone must never rewrite the account's own protections:
      // passkey changes, security-password changes, or looser spend limits.
      expect(isStepUpMethodAllowedForScope(scope, "totp")).toBe(false);
      expect(isStepUpMethodAllowedForScope(scope, "passkey")).toBe(true);
      expect(isStepUpMethodAllowedForScope(scope, "pin")).toBe(true);
      expect(isStepUpMethodAllowedForScope(scope, "password")).toBe(true);
    }

    // API route guard: /api/auth/2fa/verify/totp refuses minting step-up tokens wherever the policy bans them
    const totpRoute = readFileSync(resolve(process.cwd(), "src/app/api/auth/2fa/verify/totp/route.ts"), "utf8");
    expect(totpRoute).toContain('isStepUpMethodAllowedForScope(parsed.data.actionScope, "totp")');
    expect(totpRoute).toContain("Google Authenticator cannot approve this action on its own");

    // Backend approval guard: verifyApproval rejects TOTP for payment/transfer and security-posture actions
    const approvalsSrc = readFileSync(resolve(process.cwd(), "src/lib/approvals.ts"), "utf8");
    expect(approvalsSrc).toContain('!((isTier2Outbound || isSecurityPosture) && p.approval.verifiedMfaMethod === "totp")');

    // Frontend modal uses scope-aware method resolver (hides GA from "Verify another way")
    const modalSrc = readFileSync(resolve(process.cwd(), "src/components/mfa-step-up-modal.tsx"), "utf8");
    expect(modalSrc).toContain("resolveStepUpMethodsForScope");
    expect(modalSrc).toContain("passkeyFallbackNote");
  });
});

describe("External-App Send Removal (Fazer-Only Authenticated Send Policy)", () => {
  it("removes X-reply send cron/lib and Telegram bot approval execution routes completely", () => {
    expect(existsSync(resolve(process.cwd(), "src/app/api/cron/x-replies/route.ts"))).toBe(false);
    expect(existsSync(resolve(process.cwd(), "src/lib/x-replies.ts"))).toBe(false);
    expect(existsSync(resolve(process.cwd(), "src/app/api/telegram/approvals/[id]/route.ts"))).toBe(false);
    const paymentsCron = readFileSync(resolve(process.cwd(), "src/app/api/cron/payments/route.ts"), "utf8");
    expect(paymentsCron).not.toContain("runXReplies");
  });

  it("auto-disables legacy X replies and Telegram bot flags on 2FA enrollment, audited", () => {
    const src = readFileSync(resolve(process.cwd(), "src/lib/mfa.ts"), "utf8");
    expect(src).toContain("xRepliesFrom: null, telegramBotFrom: null");
    expect(src).toContain("settingsAudit");
    expect(src).toContain("xReplies: { from: true, to: false }");
    expect(src).toContain("telegramBot: { from: true, to: false }");
  });

  it("unconditionally rejects enabling X replies or Telegram bot sends via PUT /api/settings", () => {
    const src = readFileSync(resolve(process.cwd(), "src/app/api/settings/route.ts"), "utf8");
    expect(src).toContain("parsed.data.xReplies === true || parsed.data.telegramBot === true");
    expect(src).toContain("xReplies: false");
    expect(src).toContain("telegramBot: false");
    expect(src.indexOf("parsed.data.xReplies === true || parsed.data.telegramBot === true")).toBeLessThan(
      src.indexOf("requireTwoFactorStepUp(request"),
    );
  });

  it("lets a consumed step-up token stand in for the passkey/password approval (one prompt)", () => {
    const route = readFileSync(resolve(process.cwd(), "src/app/api/settings/route.ts"), "utf8");
    expect(route).toContain("mfaVerified: twoFactor.enabled");
    const lib = readFileSync(resolve(process.cwd(), "src/lib/settings.ts"), "utf8");
    expect(lib).toContain("needsApproval && !p.mfaVerified");
  });

  it("removes external social payment toggles from Limits & Approvals UI", () => {
    const src = readFileSync(resolve(process.cwd(), "src/app/(app)/settings/security-settings.tsx"), "utf8");
    expect(src).not.toContain("X reply payments");
    expect(src).not.toContain("Telegram Bot Controls");
    expect(src).toContain("if (twoFactorEnabled) {");
    expect(src).toContain("delete payload.xReplies");
    expect(src).toContain("delete payload.telegramBot");
  });

  it("ensures Telegram bot contains zero outbound send/debit execution paths", () => {
    const tg = readFileSync(resolve(process.cwd(), "src/lib/telegram-bot.ts"), "utf8");
    expect(tg).not.toContain("createPayment(");
    expect(tg).not.toContain("transferUsdcOnSolanaFromCircleWallet(");
    expect(tg).not.toContain("runCryptoSend(");
    expect(tg).not.toContain("executeGaslessRouterSend(");
    expect(tg).toContain("Open Fazer to Send");
  });
});

describe("2FA Step-Up TTL & Smart Auto-Requote Tolerance", () => {
  it("uses 120s step-up TTL and 180s quote TTL", () => {
    expect(MFA_STEP_UP_TTL_MS).toBe(120_000);
    expect(DEFAULT_QUOTE_TTL_MS).toBe(180_000);
  });

  it("auto-accepts lower, equal, <= $0.05, or <= 10% fee deltas and flags large spikes", () => {
    // Lower or equal
    expect(isQuoteSpikeWithinTolerance(100_000n, 80_000n)).toBe(true);
    expect(isQuoteSpikeWithinTolerance(100_000n, 100_000n)).toBe(true);
    // <= $0.05 delta (even if > 10%)
    expect(isQuoteSpikeWithinTolerance(10_000n, 60_000n)).toBe(true);
    // <= 10% delta (even if > $0.05)
    expect(isQuoteSpikeWithinTolerance(1_000_000n, 1_100_000n)).toBe(true);
    // Spike BOTH > $0.05 AND > 10%
    expect(isQuoteSpikeWithinTolerance(200_000n, 300_000n)).toBe(false);
  });

  it("returns expiredPayload on aged quote tokens for tolerance comparison", () => {
    const secret = "test-quote-secret-32-characters-min!!";
    const t0 = 1_700_000_000_000;
    const token = signActionQuoteToken(
      {
        userId: "user-1",
        networkMode: "mainnet",
        action: "bridge",
        sourceChain: "arc",
        destChain: "base",
        inputAmountUnits: "10000000",
        walletDebitUnits: "10000000",
        recipientReceiveUnits: "9950000",
        fazerTotalFeeUnits: "50000",
        sourceGasFeeUnits: "0",
        destGasFeeUnits: "45000",
        platformFeeUnits: "5000",
        feeMode: "deducted_from_amount",
      },
      { secret, now: t0 },
    );

    // Valid at 179s
    const fresh = verifyActionQuoteToken(
      token,
      { userId: "user-1", action: "bridge", sourceChain: "arc", destChain: "base", inputAmountUnits: 10_000_000n },
      { secret, now: t0 + 179_000 },
    );
    expect(fresh.ok).toBe(true);

    // Expired at 181s, returns expiredPayload for tolerance check
    const aged = verifyActionQuoteToken(
      token,
      { userId: "user-1", action: "bridge", sourceChain: "arc", destChain: "base", inputAmountUnits: 10_000_000n },
      { secret, now: t0 + 181_000 },
    );
    expect(aged.ok).toBe(false);
    if (!aged.ok) {
      expect(aged.code).toBe("QUOTE_EXPIRED");
      expect(aged.expiredPayload?.fazerTotalFeeUnits).toBe("50000");
    }
  });
});

describe("2FA Login Flow & Global Lock Gate Mounting", () => {
  it("dedupedJsonMeta preserves 403 MFA_REQUIRED JSON body while dedupedJson still returns null", async () => {
    resetSharedFetchForTest();
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          error: { code: "MFA_REQUIRED", message: "Two-factor authentication is required" },
          mfaRequired: true,
          methods: { totp: true, passkey: true, password: false },
        }),
        { status: 403, headers: { "content-type": "application/json" } },
      )) as typeof fetch;

    try {
      const meta = await dedupedJsonMeta<unknown>("/api/me");
      expect(meta.status).toBe(403);
      expect(meta.data).toBeNull();
      expect(toSession(meta.status, meta.data ?? meta.errorBody)).toEqual({
        status: "mfa-required",
        methods: { totp: true, passkey: true, password: false },
      });

      resetSharedFetchForTest();
      const plain = await dedupedJson<unknown>("/api/me");
      expect(plain).toBeNull();
    } finally {
      globalThis.fetch = origFetch;
      resetSharedFetchForTest();
    }
  });

  it("wires root-level MfaLockGate gating, Email OTP busy reset, and global 403 MFA_REQUIRED interceptor", () => {
    const sessionSrc = readFileSync(resolve(process.cwd(), "src/components/session.tsx"), "utf8");
    expect(sessionSrc).toContain("subscribeMfaRequired");
    // Must NOT render {children} while session.status === "mfa-required" or the gate is held
    // across the post-unlock navigation (`unlockingFrom`), and must render MfaLockGate then.
    expect(sessionSrc).toContain('session.status === "mfa-required" ? "mfa"');
    expect(sessionSrc).toContain("unlockingFrom !== null");
    expect(sessionSrc).toMatch(/activeGate === "mfa" \? \([\s\S]*?<MfaLockGate[\s\S]*?\) : /);
    // Post-unlock the gate stays mounted over the transit navigation on /setup and /sign-in.
    expect(sessionSrc).toContain("setUnlockingFrom(pathname)");
    expect(sessionSrc).toContain("router.replace(target)");

    const signInSrc = readFileSync(resolve(process.cwd(), "src/app/sign-in/sign-in-form.tsx"), "utf8");
    expect(signInSrc).toContain('invalidateSharedFetch("/api/me")');
    expect(signInSrc).toContain("setEmailBusy(false)");

    const clientSrc = readFileSync(resolve(process.cwd(), "src/lib/api/client.ts"), "utf8");
    expect(clientSrc).toContain("notifyMfaRequired");
    expect(clientSrc).toContain("MFA_REQUIRED");
  });

  it("strictly filters enrolled methods, never shows Passkey when unenrolled or unsupported", () => {
    // Google Auth + Security Password, NO passkey registered -> never includes passkey
    expect(
      resolveEnrolledMfaMethods({ totp: true, passkey: false, password: true }, true),
    ).toEqual(["totp", "password"]);

    // Passkey registered, but device does not support platform WebAuthn -> hides passkey
    expect(
      resolveEnrolledMfaMethods({ totp: true, passkey: true, password: true }, false),
    ).toEqual(["totp", "password"]);

    // All 3 enrolled & supported -> shows all 3 in chooser order
    expect(
      resolveEnrolledMfaMethods({ totp: true, passkey: true, password: true }, true),
    ).toEqual(["passkey", "totp", "password"]);

    // Single method enrolled -> length 1 (opens directly without chooser)
    expect(
      resolveEnrolledMfaMethods({ totp: true, passkey: false, password: false }, true),
    ).toEqual(["totp"]);
  });
});
