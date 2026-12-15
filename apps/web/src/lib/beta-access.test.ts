import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  betaAdminEmails,
  betaCodeMatches,
  betaEnvCodes,
  isBetaAdmin,
  matchesAnyEnvCode,
  normalizeBetaCode,
  normalizeBetaEmail,
  privateBetaEnabled,
} from "./beta-access";

const root = join(__dirname, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

afterEach(() => {
  delete process.env.PRIVATE_BETA_ENABLED;
  delete process.env.BETA_ADMIN_EMAILS;
  delete process.env.BETA_ACCESS_CODES;
});

describe("privateBetaEnabled", () => {
  it("is true only for the exact true flag, so public launch is a single env flip", () => {
    expect(privateBetaEnabled({})).toBe(false);
    expect(privateBetaEnabled({ PRIVATE_BETA_ENABLED: "false" })).toBe(false);
    expect(privateBetaEnabled({ PRIVATE_BETA_ENABLED: "1" })).toBe(false);
    expect(privateBetaEnabled({ PRIVATE_BETA_ENABLED: "true" })).toBe(true);
    expect(privateBetaEnabled({ PRIVATE_BETA_ENABLED: " TRUE " })).toBe(true);
  });
});

describe("betaAdminEmails", () => {
  it("parses the configured team list case-insensitively with whitespace trimmed", () => {
    const env = { BETA_ADMIN_EMAILS: "0xzaxcrypto@gmail.com, devpersonal007@gmail.com" };
    expect(betaAdminEmails(env)).toEqual(["0xzaxcrypto@gmail.com", "devpersonal007@gmail.com"]);
  });

  it("strips an accidental leading @ before the local-part", () => {
    expect(normalizeBetaEmail("@0xzaxcrypto@gmail.com")).toBe("0xzaxcrypto@gmail.com");
    expect(betaAdminEmails({ BETA_ADMIN_EMAILS: "@0xzaxcrypto@gmail.com" })).toEqual(["0xzaxcrypto@gmail.com"]);
  });

  it("matches admin emails regardless of input casing", () => {
    const env = { BETA_ADMIN_EMAILS: "0xzaxcrypto@gmail.com" };
    expect(isBetaAdmin("0xZaxCrypto@gmail.com", env)).toBe(true);
    expect(isBetaAdmin("  0XZAXCRYPTO@GMAIL.COM  ", env)).toBe(true);
    expect(isBetaAdmin("someone-else@gmail.com", env)).toBe(false);
    expect(isBetaAdmin(null, env)).toBe(false);
    expect(isBetaAdmin(undefined, env)).toBe(false);
  });
});

describe("beta invite code normalization", () => {
  it("trims and lowercases so codes verify case-insensitively", () => {
    expect(normalizeBetaCode("  ABC-123 ")).toBe("abc-123");
    expect(betaEnvCodes({ BETA_ACCESS_CODES: " Alpha-1 ,BETA-2,, " })).toEqual(["alpha-1", "beta-2"]);
  });

  it("constant-time comparison accepts exact matches and rejects near misses", () => {
    expect(betaCodeMatches("abc-123", "abc-123")).toBe(true);
    expect(betaCodeMatches("abc-123", "abc-124")).toBe(false);
    expect(betaCodeMatches("abc-123", "abc-123-longer")).toBe(false);
    expect(betaCodeMatches("abc-123", "")).toBe(false);
  });

  it("matchesAnyEnvCode checks every configured code without leaking position", () => {
    const env = { BETA_ACCESS_CODES: "first-code, second-code" };
    expect(matchesAnyEnvCode("first-code", env)).toBe(true);
    expect(matchesAnyEnvCode("second-code", env)).toBe(true);
    expect(matchesAnyEnvCode("third-code", env)).toBe(false);
    expect(matchesAnyEnvCode("second-code", {})).toBe(false);
  });
});

describe("beta gate wiring pins", () => {
  it("every onboarding and provisioning API route enforces the beta gate server-side", () => {
    const enforced = [
      join("app", "api", "wallet", "provision", "route.ts"),
      join("app", "api", "wallet", "route.ts"),
      join("app", "api", "pin", "route.ts"),
      join("app", "api", "profile", "route.ts"),
      join("app", "api", "passkey", "grant", "route.ts"),
    ];
    for (const route of enforced) {
      expect(read(route), `${route} must require beta access`).toContain("requireBetaAccess");
    }
  });

  it("every outbound transfer route enforces the beta gate server-side", () => {
    for (const route of ["send", "send/crypto", "send/fazer"]) {
      const source = read(join("app", "api", ...route.split("/"), "route.ts"));
      expect(source, `${route} must require beta access`).toContain("requireBetaAccess");
    }
  });

  it("the wallet creation funnel hard-blocks creation for unapproved users", () => {
    const wallets = read(join("lib", "wallets.ts"));
    expect(wallets).toContain("assertBetaAllowsWalletCreation");
    // The check must sit after the provider lookup but before createUserWallet.
    const callIdx = wallets.indexOf("await assertBetaAllowsWalletCreation");
    expect(callIdx).toBeGreaterThan(-1);
    expect(wallets.indexOf("provider.findUserWallet")).toBeLessThan(callIdx);
    expect(callIdx).toBeLessThan(wallets.indexOf("provider.createUserWallet"));
  });

  it("guarded translates the backstop error into the same clean 403", () => {
    const http = read(join("lib", "http.ts"));
    expect(http).toContain("BetaAccessRequiredError");
    expect(http).toContain('"BETA_ACCESS_REQUIRED"');
  });

  it("the gate UI has no skip, close, or escape control", () => {
    const gate = read(join("components", "beta-access-gate.tsx"));
    // No skip affordance as a control: the word may appear in comments documenting the ban.
    expect(gate).not.toMatch(/>\s*Skip\s*</);
    expect(gate).not.toMatch(/"Skip"|'Skip'/);
    expect(gate).not.toContain("onClose");
    expect(gate).not.toContain("X,");
    expect(gate).toContain("Private Beta Access");
    expect(gate).toContain("Enter your invite code to continue setting up your Fazer wallet.");
    expect(gate).toContain("Sign out / use a different account");
    // The sign-out control must actually invoke the shell's signOut, not render dead text.
    expect(gate).toContain("await onSignOut()");
    // Passing the gate is a server truth refresh, never a client-side state flip.
    expect(gate).toContain('invalidateSharedFetch("/api/me"');
    expect(gate).toContain("await onUnlocked()");
  });

  it("the session shell mounts the gate over app surfaces but never over setup exemption mistakes", () => {
    const session = read(join("components", "session.tsx"));
    expect(session).toContain("BetaAccessGate");
    expect(session).toContain("betaGated");
    // /setup must not be in the beta exemption list - holding users before step 1 is the point.
    const exemptBlock = session.slice(session.indexOf("const betaExempt"), session.indexOf("const betaGated"));
    expect(exemptBlock).not.toContain('"/setup"');
    expect(exemptBlock).toContain('"/claim"');
  });
});
