import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  isPasskeyCeremonyInFlight,
  PasskeyError,
  toPasskeyError,
  withPasskeySingleFlight,
} from "./passkey";

function named(name: string): Error {
  const error = new Error("browser message");
  error.name = name;
  return error;
}

const passkeySrc = readFileSync(join(__dirname, "passkey.ts"), "utf8");
const grantRouteSrc = readFileSync(join(__dirname, "..", "app", "api", "passkey", "grant", "route.ts"), "utf8");
const stepUpRouteSrc = readFileSync(join(__dirname, "..", "app", "api", "passkey", "step-up", "route.ts"), "utf8");
const mfaOptRouteSrc = readFileSync(
  join(__dirname, "..", "app", "api", "auth", "2fa", "verify", "passkey", "options", "route.ts"),
  "utf8",
);
const stepUpLibSrc = readFileSync(join(__dirname, "step-up.ts"), "utf8");
const mfaPasskeyLibSrc = readFileSync(join(__dirname, "mfa-passkey.ts"), "utf8");
const passkeysRowSrc = readFileSync(join(__dirname, "..", "app", "(app)", "settings", "passkeys.tsx"), "utf8");
const appLockSrc = readFileSync(join(__dirname, "..", "components", "app-lock-gate.tsx"), "utf8");
const mfaLockSrc = readFileSync(join(__dirname, "..", "components", "mfa-lock-gate.tsx"), "utf8");
const mfaStepUpSrc = readFileSync(join(__dirname, "..", "components", "mfa-step-up-modal.tsx"), "utf8");

describe("toPasskeyError", () => {
  it("treats a closed or timed-out prompt as cancelled", () => {
    expect(toPasskeyError(named("NotAllowedError")).reason).toBe("cancelled");
    expect(toPasskeyError(named("AbortError")).reason).toBe("cancelled");
    expect(toPasskeyError(Object.assign(new Error("x"), { code: "ERROR_CEREMONY_ABORTED" })).reason).toBe("cancelled");
  });

  it("says when the browser can't use a passkey", () => {
    expect(toPasskeyError(named("NotSupportedError")).reason).toBe("unsupported");
  });

  it("explains a passkey that is already added", () => {
    expect(toPasskeyError(named("InvalidStateError")).message).toBe("That passkey is already added.");
  });

  it("keeps its own errors and covers the rest", () => {
    const own = new PasskeyError("failed", "Couldn't save the passkey. Try again.");
    expect(toPasskeyError(own)).toBe(own);
    expect(toPasskeyError("weird").message).toBe("The passkey check didn't work. Try again.");
  });
});

describe("withPasskeySingleFlight", () => {
  it("prevents concurrent duplicate WebAuthn calls and releases cleanly on settle", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });

    expect(isPasskeyCeremonyInFlight()).toBe(false);
    const first = withPasskeySingleFlight(async () => {
      expect(isPasskeyCeremonyInFlight()).toBe(true);
      await gate;
      return "ok";
    });

    await expect(withPasskeySingleFlight(async () => "second")).rejects.toMatchObject({
      name: "PasskeyError",
      reason: "cancelled",
    });

    release();
    expect(await first).toBe("ok");
    expect(isPasskeyCeremonyInFlight()).toBe(false);
  });

  it("releases the single-flight lock after NotAllowedError cancellation", async () => {
    await expect(
      withPasskeySingleFlight(async () => {
        throw toPasskeyError(named("NotAllowedError"));
      }),
    ).rejects.toMatchObject({ reason: "cancelled" });
    expect(isPasskeyCeremonyInFlight()).toBe(false);
  });
});

describe("Add another passkey 2-prompt flow (no 3x loop or action mismatch)", () => {
  it("POST /api/passkey/grant forwards consumed 2FA step-up method to grantPasskeyChange", () => {
    expect(grantRouteSrc).toContain("verifyTwoFactorStepUp");
    expect(grantRouteSrc).not.toContain("requireTwoFactorStepUp");
    expect(grantRouteSrc).toContain("verifiedMfaMethod: mfa.method");
  });

  it("PasskeysRow guards add/remove against double-click and resets cleanly on cancel", () => {
    expect(passkeysRowSrc).toContain("addingRef");
    expect(passkeysRowSrc).toContain("removingRef");
    expect(passkeysRowSrc).toContain("Passkey setup cancelled.");
  });
});

describe("repo-wide Preparing passkey toast and unified WebAuthn wrapper", () => {
  it("routes every WebAuthn UI entry point through passkey.ts without raw startAuthentication calls", () => {
    for (const [name, src] of [
      ["app-lock-gate.tsx", appLockSrc],
      ["mfa-lock-gate.tsx", mfaLockSrc],
      ["mfa-step-up-modal.tsx", mfaStepUpSrc],
    ] as const) {
      expect(src, `${name} must use runPasskeyAuthentication`).toContain("runPasskeyAuthentication");
      expect(src, `${name} must not call startAuthentication directly`).not.toContain("startAuthentication(");
      expect(src, `${name} must check isPasskeyCeremonyInFlight`).toContain("isPasskeyCeremonyInFlight");
      expect(src, `${name} must trigger Preparing passkey toast`).toContain("Preparing passkey...");
    }
  });

  it("shows Preparing passkey toast immediately and dismisses before WebAuthn and in finally", () => {
    expect(passkeySrc).toContain('toast.loading(preparingLabel, { id: "step-up-preparing", duration: 20000 })');
    expect(passkeySrc).toContain('toast.dismiss("step-up-preparing")');
    expect(passkeySrc).toContain("startAuthentication({ optionsJSON })");
    expect(passkeySrc).toContain("startRegistration({ optionsJSON })");
  });
});

describe("WebAuthn latency optimizations", () => {
  it("hints client-device and attestation=none for fast local OS prompts", () => {
    expect(stepUpLibSrc).toContain('hints: ["client-device"]');
    expect(mfaPasskeyLibSrc).toContain('hints: ["client-device"]');
    expect(passkeySrc).toContain('hints: rawOptions.hints ?? ["client-device"]');
    expect(passkeySrc).toContain('attestation: rawOptions.attestation ?? "none"');
  });

  it("parallelizes rate-limit and JSON body parsing on passkey routes", () => {
    expect(grantRouteSrc).toContain("Promise.all([");
    expect(stepUpRouteSrc).toContain("Promise.all([");
    expect(mfaOptRouteSrc).toContain("Promise.all([");
  });
});
