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
});
