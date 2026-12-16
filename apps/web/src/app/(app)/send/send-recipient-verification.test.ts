import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SocialRecipientFound } from "./send-wizard-parts";
import { SendWizard } from "./send-wizard";

/* -------------------------------------------------------------------------- */
/* SocialRecipientFound: the pill is linkage truth, never a cosmetic check    */
/* -------------------------------------------------------------------------- */

const avatar = createElement("div", null, "VA");

describe("SocialRecipientFound Fazer Verified pill", () => {
  const platforms = [
    { id: "x", icon: "/brand/x.svg" },
    { id: "github", icon: "/brand/github.svg" },
    { id: "farcaster", icon: "/brand/farcaster.svg" },
    { id: "discord", icon: "/brand/discord.svg" },
  ] as const;

  for (const platform of platforms) {
    it(`renders the pill for a linked recipient on ${platform.id}`, () => {
      const html = renderToStaticMarkup(
        createElement(SocialRecipientFound, {
          avatar,
          platformIcon: platform.icon,
          name: "Recipient",
          onFazer: true,
          subline: "@recipient",
        }),
      );
      expect(html).toContain("Fazer Verified");
    });
  }

  it("renders no pill and no tag at all for an unlinked recipient", () => {
    const html = renderToStaticMarkup(
      createElement(SocialRecipientFound, {
        avatar,
        platformIcon: "/brand/x.svg",
        name: "Recipient",
        onFazer: false,
        subline: "@recipient",
      }),
    );
    expect(html).not.toContain("Fazer Verified");
    expect(html).not.toContain("New to Fazer");
  });

  it("never renders the misleading blue BadgeCheck, linked or not", () => {
    for (const onFazer of [true, false, undefined]) {
      const html = renderToStaticMarkup(
        createElement(SocialRecipientFound, {
          avatar,
          platformIcon: "/brand/x.svg",
          name: "Recipient",
          onFazer,
          subline: "@recipient",
        }),
      );
      expect(html).not.toContain("fill-[#315cff]");
      expect(html).not.toContain("BadgeCheck");
    }
  });

  it("keeps the pill monochrome: no green or tinted fills", () => {
    const html = renderToStaticMarkup(
      createElement(SocialRecipientFound, {
        avatar,
        platformIcon: "/brand/x.svg",
        name: "Recipient",
        onFazer: true,
        subline: "@recipient",
      }),
    );
    expect(html).not.toContain("bg-success");
    expect(html).not.toContain("text-success-ink");
    expect(html).toContain("bg-muted");
  });
});

/* -------------------------------------------------------------------------- */
/* Full wizard: protection step is skipped for linked recipients              */
/* -------------------------------------------------------------------------- */

const state = vi.hoisted(() => ({
  onDots: false,
}));

vi.mock("@/components/wordmark", () => ({ Wordmark: () => null, FazerMark: () => null, LogoMark: () => null, FazerMark3D: () => null }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams("theme=light") }));
vi.mock("@/components/session", () => ({
  useSession: () => ({
    session: {
      status: "signed-in",
      user: { id: "user_1", email: "u@fazer.pro", name: "User" },
      profile: { username: "zax", avatarUrl: null },
      security: { password: true, twoFactorEnabled: false, outboundCooldownUntil: null },
    },
  }),
}));
vi.mock("@/components/quick-settings-drawer", () => ({ useQuickSettings: () => ({ openQuickSettings: vi.fn() }) }));
vi.mock("@/lib/network-mode-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/network-mode-client")>();
  return { ...actual, useNetworkMode: () => ["testnet", vi.fn()] as const };
});
vi.mock("@/lib/use-live-wallet", () => ({
  useLiveWallet: () => ({
    remote: { status: "ready", data: { wallet: { balance: "102.88" } } },
    multiChainBalances: {},
    reload: vi.fn(),
  }),
}));
vi.mock("@/components/recipient", () => ({
  useXProfile: () => ({
    status: "found",
    profile: { handle: "BuildWithBeast", name: "0xBeast", avatarUrl: null, onDots: state.onDots },
  }),
}));

beforeEach(() => {
  state.onDots = false;
});

function renderAmountStep() {
  const flow = { handle: "BuildWithBeast", platform: "x", amount: "10", phase: "idle", payment: null, change: vi.fn() } as unknown as Parameters<typeof SendWizard>[0]["flow"];
  return renderToStaticMarkup(createElement(SendWizard, { flow, focusedPay: true, initialRecipient: { platform: "x", handle: "BuildWithBeast" } }));
}

describe("send wizard linked-recipient flow", () => {
  it("offers Review straight from Amount for a linked recipient, skipping protection", () => {
    state.onDots = true;
    const html = renderAmountStep();
    expect(html).toMatch(/<button type="button" class="[^"]*"><span>Review<\/span>/);
    expect(html).not.toMatch(/<button type="button" class="[^"]*"><span>Next<\/span>/);
  });

  it("keeps the protection step on the path for an unlinked recipient", () => {
    state.onDots = false;
    const html = renderAmountStep();
    expect(html).toMatch(/<button type="button" class="[^"]*"><span>Next<\/span>/);
    expect(html).not.toMatch(/<button type="button" class="[^"]*"><span>Review<\/span>/);
  });
});

/* -------------------------------------------------------------------------- */
/* Source invariants: the wiring that static renders cannot reach             */
/* -------------------------------------------------------------------------- */

const wizardSrc = readFileSync(resolve(process.cwd(), "src/app/(app)/send/send-wizard.tsx"), "utf8");

describe("linked-recipient wiring invariants", () => {
  it("shows the direct-delivery note only for linked recipients, as one small plain line", () => {
    expect(wizardSrc).toContain("Already on Fazer - funds go directly to their Fazer wallet, irreversible once sent.");
    expect(wizardSrc).toMatch(/recipientOnDots\s*\?\s*\(\s*<p className="px-1 text-center/);
  });

  it("neutralizes every escrow-only control for linked recipients at the source", () => {
    expect(wizardSrc).toContain("const effectivePasswordProtected = (isPasswordProtected || isUsernameBound) && !recipientOnDots;");
    expect(wizardSrc).toContain("const effectivePrivatePayment = (isPrivatePayment || isUsernameBound) && !recipientOnDots;");
    expect(wizardSrc).toContain("!recipientOnDots && platform === \"x\"");
  });

  it("submits the canonical default expiry for direct transfers so nothing pretends expiry applies", () => {
    expect(wizardSrc).toContain("const refundDays = recipientOnDots ? DEFAULT_REFUND_DAYS");
  });

  it("hides the review-step protection chips for linked recipients", () => {
    expect(wizardSrc).toContain("!recipientOnDots && (effectivePasswordProtected || effectivePrivatePayment");
  });

  it("tells the truth on the review step: direct delivery for linked recipients, never a payment link", () => {
    expect(wizardSrc).toContain('? "Direct to Fazer Wallet"');
    expect(wizardSrc).toMatch(/recipientOnDots\s*\?\s*"Direct to Fazer Wallet"/);
  });

  it("passes linkage truth into the found card and never the old unverified flag", () => {
    expect(wizardSrc).toContain("onFazer={recipientOnDots}");
    expect(wizardSrc).not.toContain("verified={!socialLookup.profile.unverified}");
  });
});
