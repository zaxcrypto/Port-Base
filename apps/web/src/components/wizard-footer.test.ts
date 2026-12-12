import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Wizard-footer guards: every wizard's primary action (Next / Review / Confirm / Done)
 * pins to the BOTTOM of its sheet via the shared `WizardFooter` primitive - shrink-0,
 * outside the scrolling step body, with the canonical safe-area padding - instead of
 * floating directly under short content.
 */
const root = join(__dirname, "..");
const src = (rel: string) => readFileSync(join(root, rel), "utf8");

describe("WizardFooter primitive", () => {
  const footer = src("components/wizard-footer.tsx");

  it("is shrink-0 with the canonical safe-area bottom padding", () => {
    expect(footer).toContain("shrink-0");
    expect(footer).toContain("pb-[max(20px,env(safe-area-inset-bottom))]");
    expect(footer).toContain("pt-3");
  });

  it("offers the hairline variant only as a prop", () => {
    expect(footer).toContain("border-t border-border/40");
  });

  it("WizardBody is the scrolling flex-1 step body", () => {
    expect(footer).toContain("flex-1 min-h-0 overflow-y-auto");
  });
});

describe("send wizard", () => {
  const parts = src("app/(app)/send/send-wizard-parts.tsx");
  const wizard = src("app/(app)/send/send-wizard.tsx");
  const form = src("app/(app)/send/send-form.tsx");

  it("SendFooterBar wraps WizardFooter instead of duplicating padding", () => {
    expect(parts).toContain('import { WizardFooter } from "@/components/wizard-footer";');
    expect(parts).toContain("return <WizardFooter>{children}</WizardFooter>;");
    expect(parts).not.toContain("pb-[max(16px,env(safe-area-inset-bottom))]");
  });

  it("the drawer form fills the sheet so the footer anchors to the bottom", () => {
    expect(form).toContain('inDrawer && "flex-1 min-h-0"');
  });

  it("the step body stays a scrolling sibling of the footer", () => {
    expect(parts).toContain("flex-1 min-h-0 px-5 flex flex-col relative");
    expect(parts).toContain("overflow-y-auto");
    const bodyIdx = wizard.indexOf("sendBodyClass(");
    const footerIdx = wizard.indexOf("<SendFooterBar>");
    expect(bodyIdx).toBeGreaterThan(-1);
    expect(footerIdx).toBeGreaterThan(bodyIdx);
  });

  it("the confirmed receipt's Done is rendered via the footer", () => {
    expect(wizard).toContain("hideActions");
    expect(wizard).toContain('<FazerReceiptActions onDone={onDone ?? handleStartOver} />');
  });
});

describe("FazerReceipt", () => {
  const receipt = src("components/fazer-receipt.tsx");

  it("exports a standalone actions row for footers", () => {
    expect(receipt).toContain("export function FazerReceiptActions(");
    expect(receipt).toContain("hideActions");
  });

  it("the sheet pins its actions in a WizardFooter below the scroll body", () => {
    const sheet = receipt.indexOf("export function FazerReceiptSheet(");
    const bodyIdx = receipt.indexOf("overflow-y-auto", sheet);
    const footerIdx = receipt.indexOf("<WizardFooter>", sheet);
    expect(bodyIdx).toBeGreaterThan(-1);
    expect(footerIdx).toBeGreaterThan(bodyIdx);
  });
});

describe("wizards pinned via WizardFooter", () => {
  const pinned: Array<[string, string]> = [
    ["components/swap-view.tsx", "WizardFooter"],
    ["components/portfolio-drawer.tsx", "WizardFooter"],
    ["app/claim/claim-flow.tsx", "WizardFooter"],
    ["app/refunds/refunds-view.tsx", "WizardFooter"],
    ["features/chat/chat-pay-wizard.tsx", "WizardFooter"],
    ["features/chat/chat-e2ee-pin-wizard.tsx", "WizardFooter"],
    ["features/profile/profile-wizard-sheet.tsx", "WizardFooter"],
    ["features/vaults/components/vault-deposit-drawer.tsx", "WizardFooter"],
    ["features/vaults/components/vault-deposit-drawer-live.tsx", "WizardFooter"],
    ["features/vaults/components/vault-withdraw-drawer.tsx", "WizardFooter"],
    ["features/vaults/components/vault-withdraw-drawer-live.tsx", "WizardFooter"],
    ["features/vaults/components/vault-borrow-drawer.tsx", "WizardFooter"],
    ["features/vaults/components/vault-repay-drawer.tsx", "WizardFooter"],
    ["features/landing-demo/send-wizard.tsx", "SendFooterBar"],
    ["app/(app)/send/send-wizard-parts.tsx", "WizardFooter"],
  ];

  for (const [file, marker] of pinned) {
    it(`${file} uses ${marker}`, () => {
      expect(src(file)).toContain(marker);
    });
  }

  it("vault drawers hide the receipt's inline actions and render them in the footer", () => {
    for (const f of [
      "features/vaults/components/vault-deposit-drawer.tsx",
      "features/vaults/components/vault-deposit-drawer-live.tsx",
      "features/vaults/components/vault-withdraw-drawer.tsx",
      "features/vaults/components/vault-withdraw-drawer-live.tsx",
      "features/vaults/components/vault-borrow-drawer.tsx",
      "features/vaults/components/vault-repay-drawer.tsx",
    ]) {
      const s = src(f);
      expect(s).toContain("hideActions");
      expect(s).toContain("FazerReceiptActions");
      expect(s.indexOf("<WizardFooter")).toBeGreaterThan(s.indexOf("overflow-y-auto"));
    }
  });
});
