import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/font/google", () => ({
  Outfit: () => ({ className: "", variable: "", style: {} }),
  Quicksand: () => ({ className: "", variable: "", style: {} }),
  Instrument_Sans: () => ({ className: "", variable: "", style: {} }),
  Plus_Jakarta_Sans: () => ({ className: "", variable: "", style: {} }),
}));
vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({ get: () => undefined })),
}));
vi.mock("next/server", () => ({ connection: vi.fn(async () => undefined) }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireAuthSessionAllowUnverifiedMfa: vi.fn() }));
vi.mock("./tma-gate", () => ({
  TmaGate: ({ children }: { children: React.ReactNode }) => children,
}));

import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { Hero } from "./hero";
import { DemoWalletApp } from "./landing/demo-wallet";
import { BrowserFrame, FRAME_GEOMETRY, IphoneFrame, MacBookFrame } from "./landing/device-frames";
import { ExtensionShowcase, SurfaceShowcase } from "./landing/surface-showcase";
import Home from "./page";

const SRC = join(__dirname, "..");

const LANDING_FILES = [
  "app/page.tsx",
  "app/hero.tsx",
  "app/landing/device-frames.tsx",
  "app/landing/demo-wallet.tsx",
  "app/landing/surface-showcase.tsx",
  "components/site-header.tsx",
  "components/site-footer.tsx",
] as const;

describe("Fazer landing page (/)", () => {
  it("keeps every device frame strictly concentric (outer radius = inner radius + padding)", () => {
    const { iphone, macbook, browser } = FRAME_GEOMETRY;
    expect(iphone.bezelRadius).toBe(iphone.screenRadius + iphone.bezel);
    expect(iphone.outerRadius).toBe(iphone.bezelRadius + iphone.rim);
    expect(macbook.lidRadius).toBe(macbook.screenRadius + macbook.bezel);
    expect(browser.outerRadius).toBe(browser.contentRadius + browser.padding);
    expect(browser.popup).toEqual({ width: 380, height: 600, radius: 12 });
  });

  it("renders live interactive Fazer UI inside each frame instead of static pictures", () => {
    const phone = renderToStaticMarkup(
      createElement(IphoneFrame, { testId: "iphone-mockup-wallet" }, createElement(DemoWalletApp, { surface: "phone" })),
    );
    expect(phone).toContain('data-testid="iphone-mockup-wallet"');
    expect(phone).toContain("8,973.79");
    for (const id of ["demo-tab-tokens", "demo-tab-defi", "demo-tab-activity", "demo-nav-home", "demo-nav-send", "demo-nav-bridge", "demo-nav-vaults"]) {
      expect(phone).toContain(`data-testid="${id}"`);
    }
    expect(phone).toContain("<button");

    const tma = renderToStaticMarkup(createElement(IphoneFrame, {}, createElement(DemoWalletApp, { surface: "tma" })));
    expect(tma).toContain('data-testid="demo-tma"');
    expect(tma).toContain("Close");

    const mac = renderToStaticMarkup(
      createElement(MacBookFrame, { testId: "macbook-mockup" }, createElement(DemoWalletApp, { surface: "desktop" })),
    );
    expect(mac).toContain('data-testid="macbook-mockup"');
    expect(mac).toContain('data-testid="demo-rail-bridge"');
    expect(mac).toContain("Gateway");

    const browser = renderToStaticMarkup(
      createElement(BrowserFrame, {
        mode: "popup",
        extensionOpen: true,
        page: createElement("div", null, "page"),
        extension: createElement(DemoWalletApp, { surface: "extension", initialView: "send", recipient: "@zax" }),
      }),
    );
    expect(browser).toContain('data-testid="demo-extension"');
    expect(browser).toContain("@zax");
    expect(browser).toContain('data-testid="demo-review"');

    expect(renderToStaticMarkup(createElement(ExtensionShowcase))).toContain('data-testid="demo-extension-pay"');
    expect(renderToStaticMarkup(createElement(SurfaceShowcase))).toContain('data-testid="surface-telegram"');
  });

  it("renders the public page with every section, navigation, and CTA", async () => {
    const headerHtml = renderToStaticMarkup(createElement(SiteHeader));
    for (const anchor of ["#features", "#security", "#faq"]) expect(headerHtml).toContain(anchor);
    expect(headerHtml).toContain("Open Fazer");
    expect(headerHtml).toContain("fixed");

    const heroHtml = renderToStaticMarkup(createElement(Hero));
    expect(heroHtml).toContain("Launch Fazer");
    expect(heroHtml).toContain("Money that moves like a message.");
    expect(heroHtml).toContain("var(--landing-nav-h)");

    const heroSource = readFileSync(join(SRC, "app/hero.tsx"), "utf8");
    expect(heroSource).toContain('scene="send"');
    expect(heroSource).toContain("mirror={status}");
    expect(heroSource).toContain("onStatus={onStatus}");
    expect(heroSource).not.toContain("DemoWalletApp");
    const sendScene = readFileSync(join(SRC, "features/landing-demo/scenes/send-scene.tsx"), "utf8");
    expect(sendScene).toContain("if (mirror)");
    expect(sendScene).toContain("demoArcFromTotal");

    const footerHtml = renderToStaticMarkup(createElement(SiteFooter));
    expect(footerHtml).toContain("Telegram Mini App");
    expect(footerHtml).toContain("Terms");

    const pageHtml = renderToStaticMarkup(await Home());
    for (const id of ["features", "security", "faq"]) expect(pageHtml).toContain(`id="${id}"`);
    expect(pageHtml).toContain("Safe at every step.");
    expect(pageHtml).toContain("Fail-closed App Lock");
  });

  it("stays zero-waste: no eager prefetch, fetch, streams, or polling in landing files", () => {
    for (const relPath of LANDING_FILES) {
      const source = readFileSync(join(SRC, relPath), "utf8");
      for (const match of source.matchAll(/<Link\b([\s\S]*?)>/g)) {
        expect(match[1], `Expected <Link> in ${relPath} to set prefetch={false}`).toContain("prefetch={false}");
      }
      expect(source).not.toMatch(/\bfetch\s*\(/);
      expect(source).not.toMatch(/\bEventSource\b/);
      expect(source).not.toMatch(/\bsetInterval\s*\(/);
      expect(source).not.toMatch(/\buseApi\b|\buseLiveWallet\b|\buseSession\b/);
    }
  });

  it("follows Fazer copy and visual rules (no 'escrow', ASCII hyphens, no drop-shadow filters)", () => {
    for (const relPath of LANDING_FILES) {
      const source = readFileSync(join(SRC, relPath), "utf8");
      expect(source.toLowerCase(), `Forbidden 'escrow' term in ${relPath}`).not.toContain("escrow");
      expect(source, `Em-dash found in ${relPath}`).not.toContain("\u2014");
      expect(source, `En-dash found in ${relPath}`).not.toContain("\u2013");
    }
    for (const relPath of ["app/landing/device-frames.tsx", "app/landing/demo-wallet.tsx", "app/landing/surface-showcase.tsx"]) {
      expect(readFileSync(join(SRC, relPath), "utf8")).not.toContain("drop-shadow");
    }
  });
});
