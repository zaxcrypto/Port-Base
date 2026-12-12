import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const wizardSrc = readFileSync(resolve(process.cwd(), "src/app/(app)/send/send-wizard.tsx"), "utf8");
const sessionSrc = readFileSync(resolve(process.cwd(), "src/components/session.tsx"), "utf8");

describe("pay overlay App Lock state", () => {
  it("routes the focused-pay panel through the AppLockGate - the focusedPay bypass is gone", () => {
    // While the App Lock is engaged the pay modal must show the unlock sheet,
    // not a SendForm whose balance skeleton can never resolve.
    expect(sessionSrc).not.toContain("focusedPayRecipient");
    expect(sessionSrc).toContain("<AppLockGate {...props} />");
  });

  it("derives the locked state from shared app-lock state, the extension bootstrap push and a server 423", () => {
    expect(wizardSrc).toContain("sharedAppLockBlocked");
    expect(wizardSrc).toContain("extensionBootstrap?.appLock.locked === true");
    expect(wizardSrc).toContain("remote.error?.status === 423");
    expect(wizardSrc).toContain("overlayBalanceSlotState({");
  });

  it("listens for the lock events instead of polling", () => {
    expect(wizardSrc).toContain('window.addEventListener(APP_LOCK_EVENT, onLockEvent)');
    expect(wizardSrc).toContain('window.addEventListener(APP_LOCK_EXTERNAL_EVENT, onLockEvent)');
    expect(wizardSrc).toContain('window.addEventListener("storage", onStorage)');
    expect(wizardSrc).not.toContain("setInterval(");
  });

  it("renders a Locked pill and disables the keypad and Next while locked", () => {
    expect(wizardSrc).toContain("Locked");
    expect(wizardSrc).toContain("disabled={overlayLocked}");
    expect(wizardSrc).toContain("const amountBlocked = overlayLocked ||");
    expect(wizardSrc).toContain("balance={overlayLocked ? 0 : Number(balance)}");
  });
});
