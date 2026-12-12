import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SendWizard } from "./send-wizard";

const state = vi.hoisted(() => ({
  sessionStatus: "loading" as "loading" | "signed-in" | "signed-out",
  networkMode: "testnet" as "testnet" | "mainnet",
  walletReady: false,
  walletFailed: false,
  walletBalance: "102.88",
  walletCalls: [] as unknown[],
  lookupStatus: "loading" as "loading" | "found" | "missing" | "unknown",
  lookupCalls: [] as unknown[],
}));

vi.mock("@/components/wordmark", () => ({ Wordmark: () => null, FazerMark: () => null, LogoMark: () => null, FazerMark3D: () => null }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams("to=BuildWithBeast&theme=light&modal=1&palette=cyan&hint=signed-in") }));
vi.mock("@/components/session", () => ({
  useSession: () => ({
    session:
      state.sessionStatus === "signed-in"
        ? {
            status: "signed-in",
            user: { id: "user_1", email: "u@fazer.pro", name: "User" },
            profile: { username: "zax", avatarUrl: null },
            security: { password: true, twoFactorEnabled: false, outboundCooldownUntil: null },
          }
        : { status: state.sessionStatus },
  }),
}));
vi.mock("@/components/quick-settings-drawer", () => ({ useQuickSettings: () => ({ openQuickSettings: vi.fn() }) }));
vi.mock("@/lib/network-mode-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/network-mode-client")>();
  return { ...actual, useNetworkMode: () => [state.networkMode, vi.fn()] as const };
});
vi.mock("@/lib/use-live-wallet", () => ({
  useLiveWallet: (opts?: unknown) => {
    state.walletCalls.push(opts);
    return {
      remote: state.walletFailed
        ? { status: "failed" }
        : state.walletReady
          ? { status: "ready", data: { wallet: { balance: state.walletBalance } } }
          : { status: "loading" },
      multiChainBalances: {},
      reload: vi.fn(),
    };
  },
}));
vi.mock("@/components/recipient", () => ({
  useXProfile: (_handle: string, _platform?: string, opts?: unknown) => {
    state.lookupCalls.push(opts);
    if (state.lookupStatus === "found") {
      return {
        status: "found",
        profile: { handle: "BuildWithBeast", name: "0xBeast", avatarUrl: null, onDots: false },
      };
    }
    if (state.lookupStatus === "missing") return { status: "missing", bot: null };
    if (state.lookupStatus === "unknown") return { status: "unknown" };
    return { status: "loading" };
  },
}));

beforeEach(() => {
  state.sessionStatus = "loading";
  state.networkMode = "testnet";
  state.walletReady = false;
  state.walletFailed = false;
  state.walletBalance = "102.88";
  state.walletCalls = [];
  state.lookupStatus = "loading";
  state.lookupCalls = [];
});

describe("focused X payment rendering", () => {
  it("mounts the Amount keypad immediately while session resolves without firing pre-auth fetches or hiding balance permanently", () => {
    const flow = { handle: "BuildWithBeast", platform: "x", amount: "", phase: "idle", payment: null, change: vi.fn() } as unknown as Parameters<typeof SendWizard>[0]["flow"];
    const html = renderToStaticMarkup(createElement(SendWizard, { flow, focusedPay: true, initialRecipient: { platform: "x", handle: "BuildWithBeast" } }));

    expect(state.walletCalls[0]).toEqual({
      enabled: false,
      includeMultiChain: false,
      includeNotifications: false,
      subscribeStream: false,
    });
    expect(state.lookupCalls[0]).toEqual({
      enabled: false,
      deferUntilPaint: true,
      retryNonce: 0,
    });
    expect(html).toContain("Paying");
    expect(html).toContain("@BuildWithBeast");
    expect(html).toContain("USDC: ");
    expect(html).toContain("Verifying recipient...");
    expect(html).toContain("Next");
    expect(html).toContain("25%");
    expect(html).not.toContain("••••");
    expect(html).not.toContain("Unlock");
    expect(html).not.toContain("Enter your 6-digit Payment PIN");
    expect(html).not.toContain("Sign out");
  });

  it("opens on the Select Asset list for a prefilled social recipient on mainnet", () => {
    state.networkMode = "mainnet";
    const flow = { handle: "BuildWithBeast", platform: "x", amount: "", phase: "idle", payment: null, change: vi.fn() } as unknown as Parameters<typeof SendWizard>[0]["flow"];
    const html = renderToStaticMarkup(createElement(SendWizard, { flow, focusedPay: true, initialRecipient: { platform: "x", handle: "BuildWithBeast" } }));

    expect(html).toContain("Select Asset");
    expect(html).toContain("Paying");
    expect(html).toContain("@BuildWithBeast");
    expect(html).toContain("USDC");
    expect(html).toContain("Ethereum");
    // The asset step shows the list, not the amount keypad.
    expect(html).not.toContain("25%");
    // Nothing precedes the asset step in a pay overlay: no Back button.
    expect(html).not.toContain('aria-label="Back"');
  });

  it("still lands on the amount step for a prefilled social recipient on testnet", () => {
    const flow = { handle: "BuildWithBeast", platform: "x", amount: "", phase: "idle", payment: null, change: vi.fn() } as unknown as Parameters<typeof SendWizard>[0]["flow"];
    const html = renderToStaticMarkup(createElement(SendWizard, { flow, focusedPay: true, initialRecipient: { platform: "x", handle: "BuildWithBeast" } }));

    expect(html).toContain("25%");
    expect(html).toContain("USDC: ");
    expect(html).not.toContain("Select Asset");
  });

  it("fetches wallet balance and recipient cleanly once session is ready and renders live USDC balance and enabled shortcuts", () => {
    state.sessionStatus = "signed-in";
    state.walletReady = true;
    state.walletBalance = "102.88";
    state.lookupStatus = "found";

    const flow = { handle: "BuildWithBeast", platform: "x", amount: "10", phase: "idle", payment: null, change: vi.fn() } as unknown as Parameters<typeof SendWizard>[0]["flow"];
    const html = renderToStaticMarkup(createElement(SendWizard, { flow, focusedPay: true, initialRecipient: { platform: "x", handle: "BuildWithBeast" } }));

    expect(state.walletCalls[0]).toEqual({
      enabled: true,
      includeMultiChain: false,
      includeNotifications: false,
      subscribeStream: false,
    });
    expect(state.lookupCalls[0]).toEqual({
      enabled: true,
      deferUntilPaint: true,
      retryNonce: 0,
    });
    expect(html).toContain("102.88");
    expect(html).not.toContain("••••");
    expect(html).not.toContain("Verifying recipient...");
    for (const percentage of ["25%", "50%", "75%", "100%"]) {
      expect(html).toMatch(new RegExp(`<button type="button" class="[^"]*">${percentage}</button>`));
    }
    expect(html).toMatch(/<button type="button" class="[^"]*"><span>Next<\/span>/);
  });

  it("renders an inline Retry control if recipient lookup settles in unknown status", () => {
    state.sessionStatus = "signed-in";
    state.walletReady = true;
    state.lookupStatus = "unknown";

    const flow = { handle: "BuildWithBeast", platform: "x", amount: "10", phase: "idle", payment: null, change: vi.fn() } as unknown as Parameters<typeof SendWizard>[0]["flow"];
    const html = renderToStaticMarkup(createElement(SendWizard, { flow, focusedPay: true, initialRecipient: { platform: "x", handle: "BuildWithBeast" } }));

    expect(html).toContain("Recipient verification unavailable.");
    expect(html).toContain("<span>Retry</span>");
    expect(html).not.toContain("Reopen to retry.");
  });

  it("never renders developer jargon in the balance pill on transient wallet failure", () => {
    state.sessionStatus = "signed-in";
    state.walletFailed = true;
    state.lookupStatus = "found";

    const flow = { handle: "BuildWithBeast", platform: "x", amount: "10", phase: "idle", payment: null, change: vi.fn() } as unknown as Parameters<typeof SendWizard>[0]["flow"];
    const html = renderToStaticMarkup(createElement(SendWizard, { flow, focusedPay: true, initialRecipient: { platform: "x", handle: "BuildWithBeast" } }));

    expect(html).not.toContain("Stale");
    expect(html).not.toContain("Retry balance");
    expect(html).not.toContain("text-amber-500");
    expect(html).toContain('aria-label="Refresh balance"');
  });
});
