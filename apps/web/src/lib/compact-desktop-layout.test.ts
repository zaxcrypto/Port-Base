import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const readSrc = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8");

describe("compact desktop icon-only rail layout (768px-1279px)", () => {
  it("switches AppShell to compact desktop at md, right aside at lg, and full desktop at xl", () => {
    const appShell = readSrc("components/app-shell.tsx");
    expect(appShell).toContain("px-0 md:px-6 lg:px-6 xl:px-8 md:gap-6 lg:gap-8 xl:gap-12");
    expect(appShell).toContain("md:overflow-y-auto no-scrollbar md:thin-scrollbar pb-0 md:max-w-lg");
    expect(appShell).toContain("w-[310px] xl:w-[340px]");
    expect(appShell).toContain("lg:flex");
    expect(appShell).toContain("bg-gradient-to-t from-background via-background/70 to-transparent md:hidden");
  });

  it("renders RailNav as icon-only below xl and full logo + labels at xl+", () => {
    const appNav = readSrc("components/app-nav.tsx");
    expect(appNav).toContain("w-[76px] xl:w-[252px]");
    expect(appNav).toContain("md:flex");
    expect(appNav).toContain('<LogoMark className="xl:hidden" />');
    expect(appNav).toContain('<Wordmark className="hidden xl:inline-flex" />');
    expect(appNav).toContain('<span className="hidden xl:inline">{label}</span>');
    expect(appNav).toContain("aria-label={label}");
    expect(appNav).toContain("<Account compact />");
    expect(appNav).toContain("xl:hidden");
    expect(appNav).toContain("fixed bottom-5 inset-x-0 flex justify-center z-40 transition-all duration-300 ease-out md:hidden");
  });

  it("mirrors AppShell column spacers in DrawerPortal across md/lg/xl", () => {
    const drawer = readSrc("components/drawer-shell.tsx");
    expect(drawer).toContain("px-0 md:px-6 lg:px-6 xl:px-8 md:gap-6 lg:gap-8 xl:gap-12 pointer-events-none");
    expect(drawer).toContain("hidden w-[76px] xl:w-[252px] shrink-0 md:block");
    expect(drawer).toContain("hidden w-[310px] xl:w-[340px] shrink-0 lg:block");
  });

  it("activates mobile collapsing hero only below 768px in WalletOverview", () => {
    const overview = readSrc("app/(app)/wallet/wallet-overview.tsx");
    expect(overview).toContain('window.matchMedia("(max-width: 767.5px)")');
    expect(overview).not.toContain('window.matchMedia("(max-width: 1279.5px)")');
  });
});
