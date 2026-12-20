import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const src = readFileSync(resolve(process.cwd(), "src/features/profile/profile-view.tsx"), "utf8");

/** The region between the menu card and the wallet drawer - where any Sign Out overlay would live. */
const signOutRegion = src.slice(src.indexOf("{/* Menu rows"), src.indexOf("{/* 1. Wallet Addresses"));

describe("profile inset-grouped menu card (sheet + page modes)", () => {
  it("renders one iOS inset-grouped card for BOTH modes - never the old 2-col action grid", () => {
    expect(src).toContain("rounded-2xl overflow-hidden fazer-divide");
    // The old 2-col action grid markers must be gone (the sign-out confirm dialog keeps its own grid).
    expect(src).not.toContain("col-span-2");
    expect(src).not.toContain("h-11 rounded-[16px]");
    for (const label of ["Wallet Address", "Social Profiles", "Privacy & Security", "Connected Devices", "Sign Out"]) {
      expect(src).toContain(`menuRow("${label}"`);
    }
  });

  it("styles only the left icon badges in strict monochrome black-and-white", () => {
    expect(src).toContain("bg-slate-100 text-slate-900 dark:bg-white/[0.08] dark:text-white");
    expect(src).toContain("ChevronRight");
  });

  it("keeps Sign Out as the final row inside the card in both modes", () => {
    expect(src).toContain('menuRow("Sign Out", LogOut, () => setSignOutConfirmOpen(true), true)');
    expect(src).toContain("text-rose-500 dark:text-rose-400");
  });
});

describe("profile floating Sign Out removal (both modes)", () => {
  it("renders ZERO floating Sign Out pill or scroll-hide logic anywhere", () => {
    expect(src).not.toContain("const signOutButton");
    expect(src).not.toContain("signOutHidden");
    expect(src).not.toContain("setSignOutHidden");
    expect(src).not.toContain("onListScroll");
    expect(src).not.toContain("scrollAnchor");
    // No absolute/fixed Sign Out overlay in either sheet or page mode.
    expect(signOutRegion).not.toContain("absolute inset-x-0 bottom-0 z-50");
    expect(signOutRegion).not.toContain("fixed inset-x-0 bottom-[5.5rem]");
    expect(signOutRegion).not.toContain("pb-[calc(env(safe-area-inset-bottom)+16px)]");
    expect(signOutRegion).not.toContain("bg-destructive hover:bg-destructive-hover");
  });
});

describe("profile hero action buttons", () => {
  it("renders Edit Profile and Share as equal-size neutral secondary pills, never colored", () => {
    const editBlock = src.slice(src.indexOf("setEditWizardOpen(true)"), src.indexOf("<span>Edit Profile</span>"));
    const shareBlock = src.slice(src.indexOf("setShareWizardOpen(true)"), src.indexOf("<span>Share</span>"));
    for (const block of [editBlock, shareBlock]) {
      expect(block).toContain("max-w-[130px]");
      expect(block).toContain("bg-white text-neutral-900 border border-black/10");
      expect(block).toContain("dark:bg-secondary/80 dark:text-white");
      expect(block).toContain("dark:from-white/[0.09]");
      expect(block).not.toContain("bg-theme-btn");
      expect(block).not.toContain("bg-[#4c1d95]");
      expect(block).not.toContain("bg-[#5b21b6]");
    }
  });
});

describe("profile scroll viewport", () => {
  it("lets the list run to the bottom edge with clearance on inner content only", () => {
    expect(src).toContain('page && "h-full"');
    expect(src).toContain("overflow-y-auto");
    // Zero padding-bottom on the sheet scroll viewport (FDS §0.6).
    expect(src).toContain('overflow-y-auto thin-scrollbar p-3 pb-0"');
    expect(src).not.toContain("pb-28");
    // Sheet mode safe-area clearance lives on a trailing inner spacer, page mode on the list.
    expect(src).toContain("pb-[max(4px,env(safe-area-inset-bottom))]");
    expect(src).toContain("pb-32 md:pb-12");
  });
});

describe("profile duplicate wallet tabs removal", () => {
  it("removes Tokens, DeFi, and Activity tabs and their dead code from profile-view", () => {
    expect(src).not.toContain("DefiPositionList");
    expect(src).not.toContain("ActivityList");
    expect(src).not.toContain("activeProfileTab");
    expect(src).not.toContain("Total Available");
    expect(src).not.toContain("MAINNET_DEFAULT_PORTFOLIO");
  });
});
