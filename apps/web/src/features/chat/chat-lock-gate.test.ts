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
      'const isChatLocked = e2eeStatus !== "ready"'
    );
  });

  it("gates the unresolved bootstrap window too, not just confirmed locked states", () => {
    // Regression: idle/loading used to mount the full interactive chat while the bootstrap
    // was still resolving. A fresh account's silent key provisioning (crypto + POST) left a
    // multi-second window where the user could browse the inbox, search, open a thread and
    // even send - then the needs_setup wizard interrupted mid-send. The gate must cover
    // every non-ready status so chat content only ever exists behind a confirmed ready key.
    expect(pageViewSrc).not.toContain(
      'isChatLocked = e2eeStatus === "needs_unlock" || e2eeStatus === "needs_setup"'
    );
  });

  it("wizard never opens during unresolved states, only on confirmed needs_setup/needs_unlock", () => {
    // Flashing the PIN wizard before the bootstrap resolves would interrogate ready users
    // on every cold entry; it may only open once the status is definitively locked.
    expect(pageViewSrc).toContain(
      '!isPinWizardDismissed && (e2eeStatus === "needs_setup" || e2eeStatus === "needs_unlock")'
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

describe("desktop popup chat surfaces share the strict gate", () => {
  const windowSrc = readFileSync(join(__dirname, "components/desktop-chat-window.tsx"), "utf8");
  const launcherSrc = readFileSync(join(__dirname, "components/desktop-chat-launcher.tsx"), "utf8");

  it("desktop window gates every non-ready status behind skeleton plus wizard", () => {
    // The floating desktop window is a separate tree from the chat page: without its own
    // gate it would be a complete bypass of the PIN boundary the moment it is mounted.
    expect(windowSrc).toContain('const isChatLocked = e2eeStatus !== "ready"');
    expect(windowSrc).toContain("ChatE2eePinWizard");
    const lockedIdx = windowSrc.indexOf("isChatLocked ? (");
    expect(lockedIdx).toBeGreaterThan(-1);
    const threadIdx = windowSrc.indexOf("<ChatActiveThread");
    expect(threadIdx).toBeGreaterThan(lockedIdx);
  });

  it("desktop wizard opens only on confirmed locked states and closes the window on dismiss", () => {
    expect(windowSrc).toContain('e2eeStatus === "needs_setup" || e2eeStatus === "needs_unlock"');
    expect(windowSrc).toContain("onClose={closeChat}");
  });

  it("launcher and minimized bar leak zero contact metadata while locked", () => {
    expect(launcherSrc).toContain('const isChatLocked = e2eeStatus !== "ready"');
    expect(launcherSrc).toContain("isChatLocked ? [] : conversations.slice(0, 3)");
    expect(launcherSrc).toContain("!isChatLocked && totalUnreadCount > 0");
    expect(windowSrc).toContain('!isChatLocked && activeConversation ? activeConversation.friend.name : "Messages"');
  });
});
