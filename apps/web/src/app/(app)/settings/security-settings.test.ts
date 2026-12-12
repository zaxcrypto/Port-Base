import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Pins the Settings save 2FA contract: with 2FA on, Save changes goes through the unified
 * FAZER_WIZARD step-up helper exactly once, never the legacy passkey/password grant, and the
 * api client can't drop a retry's Headers again.
 */
describe("Settings save, 2FA path structure", () => {
  const src = readFileSync(resolve(__dirname, "security-settings.tsx"), "utf8");
  const client = readFileSync(resolve(__dirname, "../../../lib/api/client.ts"), "utf8");
  const modal = readFileSync(resolve(__dirname, "../../../components/mfa-step-up-modal.tsx"), "utf8");

  const twoFactorBranch = src.slice(
    src.indexOf("if (twoFactorEnabled) {"),
    src.indexOf("} else {", src.indexOf("if (twoFactorEnabled) {")),
  );

  it("2FA saves go through fetchWithMfaStepUp scoped to settings, not the legacy approver", () => {
    expect(twoFactorBranch).toContain("putWithMfaStepUp(payload)");
    expect(twoFactorBranch).not.toContain("approver.run");
    const helper = src.slice(src.indexOf("async function putWithMfaStepUp"), src.indexOf("const data: unknown"));
    expect(helper).toContain("fetchWithMfaStepUp(");
    expect(helper).toContain('"settings"');
    expect(helper).toContain('"/api/settings"');
  });

  it("the api client normalizes init.headers via new Headers, a Headers instance can never spread to nothing", () => {
    expect(client).toContain("new Headers(init.headers)");
    expect(client).not.toContain("...init.headers");
    expect(client).toContain("retryHeaders.set(MFA_STEP_UP_HEADER, token)");
  });

  it("helper text matches the active approval mechanism", () => {
    expect(src).toContain('"Raising a limit asks for 2FA verification."');
    expect(src).toContain('"Raising a limit asks for your passkey or password."');
    expect(src).toContain("twoFactorEnabled\n    ?");
  });

  it("the USDC field is wide enough for 1,000,000 without clipping", () => {
    expect(src).toContain("w-[140px] sm:w-[160px]");
    expect(src).toContain("fazer-num");
  });

  it("an empty enrolled-method list shows guidance instead of a dead chooser", () => {
    expect(modal).toContain("enrolled?.length === 0");
    expect(modal).toContain("can verify on this device");
  });

  it("settings root splits Limits & Approvals, Password & Security, and Privacy in order", () => {
    const content = readFileSync(resolve(__dirname, "settings-content.tsx"), "utf8");
    const limitsAt = content.indexOf('label: "Limits & Approvals"');
    const securityAt = content.indexOf('label: "Password & Security"');
    const privacyAt = content.indexOf('label: "Privacy"');
    const accountsAt = content.indexOf('label: "Connected Accounts"');
    expect(limitsAt).toBeGreaterThan(-1);
    expect(securityAt).toBeGreaterThan(limitsAt);
    expect(privacyAt).toBeGreaterThan(securityAt);
    expect(accountsAt).toBeGreaterThan(privacyAt);
    // Limits & Approvals keeps spending rules only; credentials live in Password & Security.
    expect(content).toContain('activeSection === "security"');
    expect(content).toContain('section="approvals"');
    expect(content).toContain('section="spending"');
    // Privacy reuses the exact shared Profile privacy controls - zero duplicated logic.
    const privacy = readFileSync(resolve(__dirname, "privacy-settings.tsx"), "utf8");
    expect(privacy).toContain("PrivacyControls");
    expect(privacy).not.toContain("updateAccountPrivacy");
  });

  it("spending holds limits and rules, never PIN/passkey/2SV management", () => {
    const spendingStart = src.indexOf('id="spending"');
    const spendingEnd = src.indexOf("{showApprovals");
    const spending = src.slice(spendingStart, spendingEnd);
    expect(spending).toContain("Payment verification");
    expect(spending).toContain("Daily limit");
    expect(spending).toContain("Internal limits");
    expect(spending).toContain("TwoFactorInternalPolicyRow");
    expect(spending).not.toContain("PasswordRow");
    expect(spending).not.toContain("PasskeysRow");
    expect(spending).not.toContain("TwoStepRow");
    // Password & Security holds every credential flow, unchanged.
    expect(src).toContain('title="Login Protection"');
    expect(src).toContain('title="Payment Credentials"');
  });

  it("no longer renders a 'passkey above $X' control: every transfer authenticates", () => {
    expect(src).not.toContain("passkeyThreshold");
    expect(src).not.toMatch(/passkey above|above \$|approval threshold/i);
    // The dead informational label row is gone entirely - Spending holds only real controls.
    // Zero-kasa-kasa: static hint lines are allowed only on expandable rows, so they stay
    // hidden until the person expands the row - never as always-visible subtitles.
    for (const block of src.split("<Row").slice(1)) {
      const opening = block.slice(0, 600);
      if (/hint="[^"]+"/.test(opening)) {
        expect(opening).toContain("expandable");
      }
    }
  });
});
