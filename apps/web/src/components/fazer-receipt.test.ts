import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FazerReceiptCard } from "./fazer-receipt";

const src = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

describe("FazerReceiptCard canonical receipt", () => {
  it("renders the flat fazer.pro header, four core rows, and keeps expanded rows hidden initially", () => {
    const html = renderToStaticMarkup(
      createElement(FazerReceiptCard, {
        title: "Successfully Sent",
        subtitle: "1 USDC sent to @NEARProtocol",
        network: { name: "Arc Network", icon: "/brand/arc.svg" },
        txHash: { hash: "0x1234567890abcdef1234567890abcdef", explorerUrl: "https://example.test/tx/1" },
        expandedRows: [
          { label: "Recipient Received", value: "1 USDC" },
          { label: "Sent to", value: "@NEARProtocol" },
          { label: "Code", value: "#123456", copyValue: "#123456", mono: true },
          { label: "Timestamp", value: "Jan 1, 2026" },
        ],
        onClose: () => undefined,
        onDone: () => undefined,
      }),
    );

    expect(html).toContain("fazer.pro");
    expect(html).toContain('aria-label="Close"');
    expect(html.indexOf("fazer.pro")).toBeLessThan(html.indexOf('aria-label="Close"'));
    expect(html.indexOf('aria-label="Close"')).toBeLessThan(html.indexOf("Successfully Sent"));
    expect(html).toContain("Network");
    expect(html).toContain("Network Fee");
    expect(html).toContain("Fazer Fee");
    expect(html).toContain("Tx Hash");
    expect(html).toContain("View on Explorer");
    expect(html).toContain("Expand");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("Recipient Received");
    expect(html).not.toContain("#123456");
    expect(html).toContain("Done");
  });

  it("uses a smooth upward expand collapse animation and canonical flat blue mark", () => {
    const receipt = src("src/components/fazer-receipt.tsx");
    expect(receipt).toContain('animate={{ height: "auto", opacity: 1 }}');
    expect(receipt).toContain("exit={{ height: 0, opacity: 0 }}");
    expect(receipt).toContain("transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}");
    expect(receipt).toContain('aria-expanded={expanded}');
    expect(receipt).toContain('{expanded ? "Collapse" : "Expand"}');
    expect(receipt).toContain('setExpanded((value) => !value)');
    expect(receipt).toContain('className="h-5 w-auto shrink-0 text-[#315cff]"');
    expect(receipt).toContain("fazer.pro");
    expect(receipt).toContain("DrawerPortal");
    expect(receipt).toContain('rounded-t-[28px]');
    expect(receipt).toContain("bg-muted-foreground/25");
    expect(receipt).toContain('cn("flex w-full items-center justify-between gap-3", className)');
    expect(receipt).toContain('showHeader ? "mt-3" : "mt-0"');
  });

  it("keeps AnimatedSuccessBadge fixed-size with no infinite halo animation", () => {
    const badge = src("src/components/animated-success-badge.tsx");
    expect(badge).not.toContain("repeat: Infinity");
    expect(badge).not.toContain("animate-ping");
    expect(badge).toContain("initial={reduce ? false : { opacity: 0, scale: 0.92 }}");
    expect(badge).toContain("animate={{ opacity: 1, scale: 1 }}");
    expect(badge).toContain("pathLength: reduce ? 1 : 0");
    expect(badge).toContain("bg-success/15");
    expect(badge).toContain("bg-success text-white");
  });

  it("keeps the brand lockup and close control in one canonical header row", () => {
    const receipt = src("src/components/fazer-receipt.tsx");
    expect(receipt).toContain("export function FazerReceiptBrand()");
    expect(receipt).toContain("export function FazerReceiptHeader");
    expect(receipt).toContain("<FazerReceiptBrand />");
    expect(receipt).toContain('aria-label="Close"');
    expect(receipt.indexOf("<FazerReceiptBrand />")).toBeLessThan(receipt.indexOf('aria-label="Close"'));
  });
});

describe("canonical receipt adoption", () => {
  const surfaces = [
    "src/app/verify/[intentId]/verify-intent-view.tsx",
    "src/app/(app)/send/send-wizard.tsx",
    "src/app/claim/telegram-claim.tsx",
    "src/app/claim/claim-flow.tsx",
    "src/features/chat/chat-pay-wizard.tsx",
    "src/components/cctp-bridge-view.tsx",
    "src/features/gateway/components/gateway-deposit-form.tsx",
    "src/features/gateway/components/gateway-claim-form.tsx",
    "src/features/vaults/components/vault-deposit-drawer.tsx",
    "src/features/vaults/components/vault-withdraw-drawer.tsx",
  ];

  for (const surface of surfaces) {
    it(`${surface} renders FazerReceiptCard`, () => {
      expect(src(surface)).toContain("<FazerReceiptCard");
    });
  }

  it("sheet success states reuse the canonical single-row brand header instead of split close rows", () => {
    expect(src("src/app/(app)/send/send-wizard.tsx")).toContain("<FazerReceiptBrand />");
    expect(src("src/app/verify/[intentId]/verify-intent-view.tsx")).toContain("<FazerReceiptHeader");
    expect(src("src/features/chat/chat-pay-wizard.tsx")).toContain("<FazerReceiptHeader");
    expect(src("src/features/vaults/components/vault-deposit-drawer.tsx")).toContain("<FazerReceiptHeader");
    expect(src("src/features/vaults/components/vault-withdraw-drawer.tsx")).toContain("<FazerReceiptHeader");
  });
});
