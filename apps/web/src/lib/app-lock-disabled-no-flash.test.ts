import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const bootstrapSrc = readFileSync(join(__dirname, "server-shell-bootstrap.ts"), "utf8");
const shellGateSrc = readFileSync(join(__dirname, "..", "components", "shell-app-lock-gate.tsx"), "utf8");
const gateSrc = readFileSync(join(__dirname, "..", "components", "app-lock-gate.tsx"), "utf8");

describe("app lock disabled no-flash", () => {
  it("exposes the server-authoritative arming verdict on the shell bootstrap", () => {
    expect(bootstrapSrc).toContain("appLockRequired?: boolean;");
    expect(bootstrapSrc).toContain("appLockRequired: false");
    expect(bootstrapSrc).toContain("appLockRequired: locked");
    expect(bootstrapSrc).toContain("appLockRequired: lockArmed");
  });

  it("passes serverAppLockRequired through the shell gate and skips the TMA checking flash", () => {
    expect(shellGateSrc).toContain(
      "serverAppLockRequired={bootstrapMatchesUser ? bootstrap.appLockRequired : undefined}",
    );
    expect(shellGateSrc).toContain('inTelegram && bootstrap.appLockRequired !== false');
  });

  it("seeds appLockRequiredRef from serverAppLockRequired before the pin heuristic", () => {
    expect(gateSrc).toContain("serverAppLockRequired?: boolean;");
    expect(gateSrc).toContain(
      'typeof serverAppLockRequired === "boolean"\n      ? serverAppLockRequired\n      : serverLockState === "locked" || Boolean(serverMethods?.pin),',
    );
    expect(gateSrc).toContain("const tmaConfirmedNotRequiredRef = useRef(serverAppLockRequired === false);");
    // When undefined the old heuristic still applies, so serverLockState="locked" still arms.
    expect(gateSrc).toContain('serverLockState === "locked" || Boolean(serverMethods?.pin)');
  });

  it("disarms live idle and TMA close-lock listeners when Settings turns App Lock off", () => {
    const settingsSrc = readFileSync(
      join(__dirname, "..", "app", "(app)", "settings", "security-settings.tsx"),
      "utf8",
    );
    expect(settingsSrc).toContain('new CustomEvent("fazer:settings-updated"');
    expect(settingsSrc).toContain("appLockEnabled: savedResponse.settings.appLockEnabled");
    expect(gateSrc).toContain('window.addEventListener("fazer:settings-updated", onSettingsUpdated)');
    expect(gateSrc).toContain("if (fired || !appLockRequiredRef.current) return;");
    expect(gateSrc).toContain("setArmingEpoch((n) => n + 1)");
  });

  it("marks wallet balances for a one-shot refresh upon explicit App Lock unlock", () => {
    const walletSrc = readFileSync(join(__dirname, "use-live-wallet.ts"), "utf8");
    expect(gateSrc).toContain("markWalletNeedsPostUnlockRefresh()");
    expect(walletSrc).toContain("export function markWalletNeedsPostUnlockRefresh(): void");
    expect(walletSrc).toContain("pendingPostUnlockRefresh = false;");
    expect(walletSrc).toContain("void refreshBalances({ silent: true, auto: true });");
  });
});
