import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const raw = readFileSync(join(__dirname, "..", "components", "app-lock-gate.tsx"), "utf8");
const src = raw.replace(/\r\n/g, "\n");

describe("App Lock never auto-fires WebAuthn", () => {
  it("has no useEffect that invokes verifyPasskey", () => {
    const effects = src.match(/useEffect\(\(\) => \{[\s\S]*?\}, \[[^\]]*\]\);/g) ?? [];
    for (const effect of effects) {
      expect(effect).not.toContain("verifyPasskey");
      expect(effect).not.toContain("runPasskeyAuthentication");
    }
    expect(src).not.toContain("autoPromptedRef");
    expect(src).not.toContain("Auto-prompt");
  });

  it("verifyPasskey is only reachable from explicit user gestures", () => {
    const callSites = src.match(/void verifyPasskey\(\)/g) ?? [];
    expect(callSites.length).toBeGreaterThanOrEqual(2);
    expect(src).toContain('if (effectiveView === "passkey") void verifyPasskey();');
    expect(src).toContain('if (method === "passkey") {');
  });

  it("locked sheet idles on Verify with Passkey, not Verifying", () => {
    expect(src).toContain('"Verify with Passkey"');
    expect(src).toContain('{busy ? "Verifying..." : primaryLabel}');
    expect(src).toContain("Verify another way");
  });

  it("timeout/cancel resets to idle with a clean retry message", () => {
    expect(src).toContain('"Passkey verification timed out or was cancelled. Tap to try again."');
    expect(src).toContain("setBusy(false);");
  });
});
