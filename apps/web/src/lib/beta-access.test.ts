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
  it("onboarding routes carry no beta enforcement: testnet onboarding is open to everyone", () => {
    const open = [
      join("app", "api", "pin", "route.ts"),
      join("app", "api", "profile", "route.ts"),
      join("app", "api", "passkey", "grant", "route.ts"),
    ];
    for (const route of open) {
      const source = read(route);
      expect(source, `${route} must not gate onboarding`).not.toContain("requireBetaAccess");
      expect(source, `${route} must not gate onboarding`).not.toContain("requireMainnetBetaAccess");
    }
  });

  it("every outbound transfer route enforces the beta gate for mainnet only", () => {
    for (const route of ["send", "send/crypto", "send/fazer"]) {
      const source = read(join("app", "api", ...route.split("/"), "route.ts"));
      expect(source, `${route} must require mainnet beta access`).toContain("requireMainnetBetaAccess");
      // The enforcement must sit behind a mode check - a blanket gate would close testnet too.
      expect(source, `${route} must scope the gate to mainnet`).toMatch(/=== "mainnet"/);
    }
  });

  it("the wallet creation funnel hard-blocks only mainnet creation for unapproved users", () => {
    const wallets = read(join("lib", "wallets.ts"));
    expect(wallets).toContain("assertBetaAllowsWalletCreation");
    // The check must sit after the provider lookup but before createUserWallet.
    const callIdx = wallets.indexOf("await assertBetaAllowsWalletCreation");
    expect(callIdx).toBeGreaterThan(-1);
    expect(wallets.indexOf("provider.findUserWallet")).toBeLessThan(callIdx);
    expect(callIdx).toBeLessThan(wallets.indexOf("provider.createUserWallet"));
    // Mode-aware: testnet creation is open, so the funnel passes the wallet's mode down.
    expect(wallets).toContain("assertBetaAllowsWalletCreation(db, { id: userId }, mode)");
    const betaAccess = read(join("lib", "beta-access.ts"));
    expect(betaAccess).toContain('if (networkMode !== "mainnet") return;');
  });

  it("the grandfather rule counts only mainnet wallet rows", () => {
    const betaAccess = read(join("lib", "beta-access.ts"));
    expect(betaAccess).toContain('eq(wallets.networkMode, "mainnet")');
  });

  it("guarded translates the backstop error into the same clean 403", () => {
    const http = read(join("lib", "http.ts"));
    expect(http).toContain("MainnetBetaAccessRequiredError");
    expect(http).toContain('"MAINNET_BETA_ACCESS_REQUIRED"');
  });

  it("the network-mode switch endpoint enforces the gate for mainnet selection", () => {
    const route = read(join("app", "api", "settings", "network-mode", "route.ts"));
    expect(route).toContain("requireMainnetBetaAccess");
    expect(route).toMatch(/mode === "mainnet"/);
  });

  it("the invite-code wizard is a closable sheet, never the retired full-screen wall", () => {
    const wizard = read(join("components", "beta-access-wizard.tsx"));
    expect(wizard).toContain("DrawerPortal");
    expect(wizard).toContain("onClose");
    // No fullscreen onboarding-canvas takeover: the wizard is contextual, testnet stays usable.
    expect(wizard).not.toContain("min-h-dvh");
    expect(wizard).not.toContain('data-palette="purple"');
    // Passing the gate is a server truth refresh, never a client-side state flip.
    expect(wizard).toContain("await onUnlocked()");
  });

  it("the session shell mounts no beta wall over any surface", () => {
    const session = read(join("components", "session.tsx"));
    expect(session).not.toContain("BetaAccessGate");
    expect(session).not.toContain("betaGated");
  });

  it("the settings network toggle intercepts gated mainnet switches with the wizard", () => {
    const section = read(join("app", "(app)", "settings", "network-mode-section.tsx"));
    expect(section).toContain("BetaAccessWizard");
    // The 403 contract code drives the wizard opening - no other error may.
    expect(section).toContain('"MAINNET_BETA_ACCESS_REQUIRED"');
    // A known-gated user never fires the doomed PUT: the pre-check reads the session hint.
    expect(section).toContain("mainnetGated");
    expect(section).toContain("session.betaRequired === true");
    // Cancelling must not write anything: the close path only closes.
    expect(section).toContain("onClose={() => setBetaWizardOpen(false)}");
    // A successful redeem completes the original switch through the real persist path.
    expect(section).toContain('await performSwitch("mainnet")');
  });

  it("onboarding treats a locked mainnet rail as hidden rather than failed", () => {
    const flow = read(join("app", "setup", "setup-flow.tsx"));
    expect(flow).toContain("railLocked");
    // The smart-resume latch must ignore locked rails or beta users never resume cleanly.
    expect(flow).toContain(".filter((rail) => !railLocked(rail))");
  });
});
