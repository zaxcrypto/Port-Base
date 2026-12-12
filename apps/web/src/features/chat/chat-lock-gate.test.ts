import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const pageViewSrc = readFileSync(join(__dirname, "chat-page-view.tsx"), "utf8");
const wizardSrc = readFileSync(join(__dirname, "chat-e2ee-pin-wizard.tsx"), "utf8");

describe("strict full chat gate", () => {
  it("gates locked sessions behind an early return before the inbox tree", () => {
    const gateIdx = pageViewSrc.indexOf("if (isChatLocked)");
    expect(gateIdx).toBeGreaterThan(-1);
    const mainTreeIdx = pageViewSrc.indexOf('data-chat-active={Boolean(activeConversation)}');
    expect(mainTreeIdx).toBeGreaterThan(gateIdx);
  });

  it("covers both needs_unlock and needs_setup sessions", () => {
    expect(pageViewSrc).toContain(
      'const isChatLocked = e2eeStatus === "needs_unlock" || e2eeStatus === "needs_setup"'
    );
  });

  it("locked gate mounts zero contact metadata, threads, call logs or composer", () => {
    const gateStart = pageViewSrc.indexOf("if (isChatLocked)");
    const gateEnd = pageViewSrc.indexOf('data-chat-active={Boolean(activeConversation)}');
    const gateBlock = pageViewSrc.slice(gateStart, gateEnd);
    expect(gateBlock).toContain('data-testid="chat-locked-gate"');
    expect(gateBlock).not.toContain("filteredConversations");
    expect(gateBlock).not.toContain("CallLogRow");
    expect(gateBlock).not.toContain("activeConversation");
    expect(gateBlock).not.toContain("Encrypted message");
    expect(gateBlock).not.toContain("inputText");
    // neutral skeleton rows only, behind the wizard
    expect(gateBlock).toContain("animate-pulse");
    expect(gateBlock).toContain("{e2eePinWizard}");
  });

  it("cancel or dismiss redirects to Home on the page, closes the drawer in drawer mode", () => {
    const wizardConstStart = pageViewSrc.indexOf("const e2eePinWizard = (");
    expect(wizardConstStart).toBeGreaterThan(-1);
    const wizardConstEnd = pageViewSrc.indexOf("if (isChatLocked)");
    const block = pageViewSrc.slice(wizardConstStart, wizardConstEnd);
    expect(block).toContain('router.replace("/wallet")');
    expect(block).toContain("onCloseDrawer?.()");
    // drawer usage must not hard-navigate away from the host page
    const drawerBranch = block.indexOf("if (inDrawer)");
    const replaceIdx = block.indexOf('router.replace("/wallet")');
    expect(drawerBranch).toBeGreaterThan(-1);
    expect(replaceIdx).toBeGreaterThan(drawerBranch);
  });

  it("mounts the shared wizard element in both the locked gate and the unlocked tree", () => {
    const occurrences = pageViewSrc.split("{e2eePinWizard}").length - 1;
    expect(occurrences).toBe(2);
  });

  it("every wizard dismiss control routes through handleClose -> onClose", () => {
    expect(wizardSrc).toContain("<DrawerPortal isOpen={isOpen} onClose={handleClose}");
    // X button, Cancel button and Escape key all use handleClose
    const handleCloseUses = wizardSrc.split("handleClose").length - 1;
    expect(handleCloseUses).toBeGreaterThanOrEqual(5);
    // successful unlock calls onDone (never the redirecting onClose) first
    expect(wizardSrc).toContain("if (onDone) {");
  });

  it("wrong PIN shows inline error and never leaves the wizard busy", () => {
    expect(wizardSrc).toContain('setError(res.error ?? "Operation failed.")');
    expect(wizardSrc).toContain("setBusy(false)");
  });
});
