import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const readExtension = (path: string) => readFileSync(resolve(process.cwd(), "..", "extension", path), "utf8");

const PANEL_DIR = resolve(process.cwd(), "src/app/panel");
const panelSources = () =>
  readdirSync(PANEL_DIR)
    .filter((file) => file.endsWith(".ts") || file.endsWith(".tsx"))
    .map((file) => [file, readFileSync(resolve(PANEL_DIR, file), "utf8")] as const);

describe("extension surface split: compact popup/float vs full side panel", () => {
  it("keeps zero legacy network pills or testnet disclaimers anywhere in the panel", () => {
    for (const [file, source] of panelSources()) {
      expect(source, file).not.toContain("Arc testnet");
      expect(source, file).not.toContain("Arc Testnet");
      expect(source, file).not.toContain("Test USDC");
      expect(source, file).not.toContain("NetworkChip");
    }
  });

  it("the extension passes an explicit surface for each frame kind", () => {
    const panel = readExtension("src/panel.ts");
    expect(panel).toContain('surface: "sidepanel"');
    const popup = readExtension("src/popup.ts");
    expect(popup).toContain('surface: "popup"');
    const float = readExtension("src/float.ts");
    expect(float).toContain('surface: "float"');
    const messages = readExtension("src/messages.ts");
    expect(messages).toContain('url.searchParams.set("surface", options.surface)');
  });

  it("compact popup and float render exactly Send, Receive, Claim, Refund, Settings over Tokens and Activity", () => {
    const home = read("src/app/panel/panel-compact.tsx");
    for (const label of ['label="Send"', 'label="Receive"', 'label="Claim"', 'label="Refund"', 'label="Settings"']) {
      expect(home).toContain(label);
    }
    // Exactly five, in order, with Receive (plus) and Claim (download) visually distinct.
    const order = ['label="Send"', 'label="Receive"', 'label="Claim"', 'label="Refund"', 'label="Settings"'].map((l) => home.indexOf(l));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order]).toEqual([...order].sort((a, b) => a - b));
    expect(home).toContain('icon={Plus}');
    expect(home).toContain('icon={ArrowDownToLine}');
    // Claim is the canonical mobile claim drawer itself, in-frame.
    expect(home).toContain("ClaimDrawer");
    expect(home).toContain("@/components/claim-drawer");
    // Compact hero drops the mobile app's other actions.
    expect(home).not.toContain('label="Scan"');
    // Minimal body: Tokens and Activity underline tabs only.
    expect(home).toContain('label: "Tokens"');
    expect(home).toContain('label: "Activity"');
    expect(home).not.toContain("DefiPositionList");
    expect(home).not.toContain('label="DeFi"');
    expect(home).toContain("TokenChainList");
    // Receive is the canonical mobile receive flow - network picker, QR, chain addresses - not a forked sheet.
    expect(home).toContain("ReceiveDrawer");
    expect(home).toContain("@/components/receive-drawer");
    expect(home).not.toContain("CompactReceiveView");
    expect(home).toContain("ActivityList");
    // Clean non-overlapping 3-tier layout: fixed curved hero -> full-width tabs -> scrollable list.
    expect(home).toContain("data-compact-hero");
    // Compact hero: balanced 30%-35% viewport share - moderate padding, tight type, tabular numerals.
    expect(home).toContain("text-[38px] font-bold text-white tracking-tight leading-none fazer-num");
    expect(home).toContain("pt-3 pb-4");
    expect(home).not.toContain("sm:text-[54px]");
    expect(home).not.toContain("text-[48px]");
    expect(home).toContain("bg-theme-hero");
    expect(home).toContain("rounded-b-[36px]");
    expect(home).toContain("world-map-dots.jpg");
    expect(home).toContain("data-action-circle");
    expect(home).toContain("size-10.5");
    expect(home).not.toContain("text-[34px]");
    // The balance aggregates every chain.
    expect(home).toContain("totalPortfolio");
    // The compact hero must never drop the tokenized-stock portfolio or the gas ETH position:
    // it shares portfolioHeroTotal with the full wallet overview so the totals cannot drift.
    expect(home).toContain("useTokenizedStocks");
    expect(home).toContain("ethUsdValue");
    expect(home).toContain("portfolioHeroTotal");
    expect(home).toContain('prefix="$"');
    // No compact-mode clutter: no promo banner, no bottom nav, no floating gear.
    expect(home).not.toContain("WalletPromoBanner");
    expect(home).not.toContain("TabBar");
    const panel = read("src/app/panel/panel-app.tsx");
    expect(panel).toContain('surface === "popup" || surface === "float"');
    const compactBranch = panel.slice(panel.indexOf("if (compact)"), panel.indexOf("// Chrome's side panel"));
    expect(compactBranch).not.toContain("TabBar");
    expect(compactBranch).not.toContain("WalletShell");
    expect(compactBranch).not.toContain("WalletPromoBanner");
    expect(compactBranch).toContain("PanelCompactHome");
    // The compact home owns its scroll container, so the wrapper main must not scroll itself.
    expect(compactBranch).toContain("flex min-h-0 flex-1 flex-col overflow-hidden");
    expect(compactBranch).toContain("RefundsContent");
    expect(compactBranch).toContain("BackBar");
  });

  it("places hero before full-width tabs and dedicated list scroll without overlap or side bleed", () => {
    const home = read("src/app/panel/panel-compact.tsx");
    const heroIdx = home.indexOf("data-compact-hero");
    const tabsIdx = home.indexOf("data-compact-tabs");
    const scrollIdx = home.indexOf("data-compact-scroll");

    expect(heroIdx).toBeGreaterThan(-1);
    expect(tabsIdx).toBeGreaterThan(heroIdx);
    expect(scrollIdx).toBeGreaterThan(tabsIdx);

    // Tabs span full width in normal flex flow (never sticky top-0 over the hero and never mx-4 exposing hero edges).
    expect(home).toContain('className="relative z-10 w-full shrink-0 bg-background px-4 pt-3"');
    expect(home).not.toContain("sticky z-20 mx-4");
    expect(home).not.toContain("sticky inset-x-0 top-0 z-10 h-0");

    // List container scrolls independently beneath tabs with bottom clearance.
    expect(home).toContain('className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-3 pb-6"');
  });

  it("the compact hero wires the profile avatar and notification bell to the canonical sheets", () => {
    const home = read("src/app/panel/panel-compact.tsx");
    // The avatar is an interactive button opening the canonical profile drawer.
    expect(home).toContain('aria-label="Open your profile"');
    expect(home).toContain("setProfileOpen(true)");
    expect(home).toContain("UserProfileDrawer");
    expect(home).toContain("useSelfProfileData");
    // The bell matches the mobile button and carries the unread dot from live wallet state.
    expect(home).toContain('aria-label="Open notifications"');
    expect(home).toContain("setNotificationsOpen(true)");
    expect(home).toContain("unreadNotifications");
    expect(home).toContain("bg-destructive");
    expect(home).toContain("NotificationsDrawer");
    // Both are overlays: they never navigate, so the surface cannot leak through them.
    expect(home).not.toContain('href="/profile"');
    expect(home).not.toContain('href="/notifications"');
    // Notification items that link internally carry the surface along.
    const drawer = read("src/components/notifications-drawer.tsx");
    expect(drawer).toContain("withSurface(url, surface)");
    expect(drawer).not.toContain("router.push(url);");
  });

  it("the side panel keeps the full mobile app layout unchanged", () => {
    const panel = read("src/app/panel/panel-app.tsx");
    const sideBranch = panel.slice(panel.indexOf("// Chrome's side panel"));
    expect(sideBranch).toContain("WalletShell");
    expect(sideBranch).toContain("TabBar");
    // No extra floating settings gear overlapping the token list: settings is already inside the
    // mobile TabBar's More drawer, and compact surfaces keep their own hero Settings button.
    expect(sideBranch).not.toContain("Extension settings");
    expect(sideBranch).not.toContain("bottom-4 right-4");
    const nav = read("src/components/app-nav.tsx");
    expect(nav).toContain('href: "/settings"');
  });

  it("the extension surface survives in-frame navigation: no leak into the mobile web shell", () => {
    // /panel arms the tab-scoped guard.
    const panel = read("src/app/panel/panel-app.tsx");
    expect(panel).toContain("rememberExtensionSurface(surface)");
    // Full-page routes render bare inside the extension - never the AppShell with bottom nav.
    const shell = read("src/components/extension-surface-shell.tsx");
    expect(shell).toContain("SurfaceAwareShell");
    expect(shell).toContain("useExtensionSurface");
    for (const layout of ["src/app/claim/layout.tsx", "src/app/instantclaim/layout.tsx", "src/app/refunds/layout.tsx"]) {
      const s = read(layout);
      expect(s, layout).toContain("SurfaceAwareShell");
      expect(s, layout).not.toContain("<AppShell");
    }
    // Back targets stay in-surface: instantclaim steps back to claim, everything else to /panel.
    const header = read("src/components/page-header.tsx");
    expect(header).toContain('withSurface("/claim", surface)');
    expect(header).toContain('withSurface("/panel", surface)');
    // Links and pushes out of the claim experience carry the surface along.
    const drawer = read("src/components/claim-drawer.tsx");
    expect(drawer).toContain('withSurface("/instantclaim", surface)');
    expect(drawer).toContain('withSurface("/refunds", surface)');
    expect(drawer).not.toContain('href="/instantclaim"');
    const flow = read("src/app/claim/claim-flow.tsx");
    expect(flow).not.toContain('href="/wallet"');
    expect(flow).toContain('withSurface("/panel", surface)');
    // The helper itself: param first, then the tab-scoped guard.
    const lib = read("src/lib/extension-surface.ts");
    expect(lib).toContain("fazer-extension-surface");
    expect(lib).toContain("sessionStorage");
    expect(lib).toContain("withSurface");
  });

  it("the mobile web app is untouched: compact branching only activates on the surface param", () => {
    const panel = read("src/app/panel/panel-app.tsx");
    // Without ?surface=popup|float the full mobile layout renders, so plain fazer's mobile web is unaffected.
    expect(panel).toContain('const surface = params.get("surface")');
    expect(panel).toContain('const compact = surface === "popup" || surface === "float"');
    // WalletShell and TabBar are the app's own components, imported not forked.
    expect(panel).toContain('from "../(app)/wallet/wallet-shell"');
    expect(panel).toContain('from "@/components/app-nav"');
  });

  it("the right-edge gutter is gone: no reserved scrollbar space anywhere in extension frames", () => {
    const globals = read("src/app/globals.css");
    // Detection is pure CSS off the server-rendered attribute: component-rendered inline scripts
    // never execute under React's hoisting, so a script-added class cannot be the mechanism.
    expect(globals).toContain("html:has([data-panel-frame])");
    // The root-class layer covers every screen the frame can reach - lock screen, portals,
    // fixed overlays, and the surface-aware full pages that carry no panel wrapper.
    expect(globals).toContain("html.fazer-ext-surface,");
    expect(globals).toContain("html.fazer-ext-surface body");
    expect(globals).toContain("html.fazer-ext-surface *::-webkit-scrollbar");
    expect(globals).toContain("overflow-x: hidden !important");
    expect(globals).toContain("max-width: 100% !important");
    // Scroll-lock compensation is neutralized inside the frame.
    expect(globals).toContain("body[data-scroll-locked]");
    expect(globals).toContain("--removed-body-scroll-bar-size: 0px !important");
    expect(globals).toContain("padding-right: 0 !important");
    // The class is stamped before first paint by the root layout script.
    const layout = read("src/app/layout.tsx");
    expect(layout).toContain('id="fazer-ext-surface"');
    expect(layout).toContain("beforeInteractive");
    expect(layout).toContain("sessionStorage");
    expect(layout).toContain("window.top!==window.self");
    expect(globals).toContain("scrollbar-gutter: auto !important");
    expect(globals).toContain("scrollbar-width: none !important");
    expect(globals).toContain("-ms-overflow-style: none !important");
    expect(globals).toContain("[data-panel-frame] *::-webkit-scrollbar");
    expect(globals).toContain("display: none !important");
    // The page emits the server-rendered wrapper, layout-transparent through display:contents.
    const page = read("src/app/panel/page.tsx");
    expect(page).toContain("data-panel-frame");
    expect(page).toContain('className="contents"');
    const theme = read("src/app/panel/panel-theme.tsx");
    expect(theme).not.toContain("panel-frame");
    const panel = read("src/app/panel/panel-app.tsx");
    expect(panel).toContain("panel-no-scrollbars");
    // The extension shells themselves reserve nothing and show no tracks.
    for (const file of ["public/panel.html", "public/popup.html", "public/float.html"]) {
      const shell = readExtension(file);
      expect(shell, file).toContain("scrollbar-gutter: auto");
      expect(shell, file).toContain("scrollbar-width: none");
      expect(shell, file).toContain("display: none");
      expect(shell, file).toContain("padding: 0");
      expect(shell, file).toContain("width: 100%");
      expect(shell, file).toContain("position: fixed");
      expect(shell, file).toContain("inset: 0");
    }
  });

  it("settings stays the grouped minimal surface without X-specific copy while keeping backwards-compatible keys", () => {
    const settings = read("src/app/panel/panel-settings.tsx");
    expect(settings).toContain("useFloatingButton");
    // The display mode picker is the one and only surface choice: the legacy open-in picker and any
    // copy pointing at the side panel as a mode stay gone (the panel is a destination, not a mode).
    expect(settings).not.toContain("useOpenIn");
    expect(settings).not.toContain("Open the wallet in");
    expect(settings).not.toContain('value="page"');
    expect(settings).not.toContain("Side panel");
    expect(settings).toContain("useExtensionMode");
    expect(settings).toContain('label="Extension Mode"');
    expect(settings).toContain('value="floating"');
    expect(settings).toContain('value="popup"');
    expect(settings).toContain('label="Floating button"');
    expect(settings).not.toContain("Floating button on X");
    expect(settings).not.toContain(">On X<");
    expect(settings).toContain("Limits & Approvals");
    expect(settings).toContain("Password & Security");
    expect(settings).toContain("Personalization");
    expect(settings).toContain("Open full Settings on Fazer");
    expect(settings).not.toContain("SecuritySettings");
    expect(settings).not.toContain("PlatformAccountRows");
  });

  it("compact surfaces carry the side panel header button next to the notification bell", () => {
    const compact = read("src/app/panel/panel-compact.tsx");
    expect(compact).toContain("PanelRight");
    expect(compact).toContain('aria-label="Open in Side Panel"');
    expect(compact).toContain('title="Open in Side Panel"');
    expect(compact).toContain("openWalletInSidePanel");
    // The button only renders inside the extension's own frames, never on the open web.
    expect(compact).toContain("useInExtensionFrame");
    expect(compact).toContain("inExtensionFrame ? (");
    const hook = read("src/lib/use-floating-button.ts");
    expect(hook).toContain('"fazer/open-side-panel"');
    expect(hook).toContain("window.parent.postMessage");
  });

  it("keeps the modal payment wizard path untouched", () => {
    const panel = read("src/app/panel/panel-app.tsx");
    expect(panel).toContain('params.get("modal") === "1"');
    expect(panel).toContain("postExtensionClose");
    expect(panel).toContain("initialRecipient={validRecipient}");
    expect(panel).toContain("<SendForm");
  });

  it("delegates camera through the extension frames so Scan can read QR codes in the side panel", () => {
    for (const file of ["public/panel.html", "public/popup.html", "public/float.html"]) {
      expect(readExtension(file), file).toContain("camera 'src'");
    }
    const content = readExtension("src/content.ts");
    expect(content).toContain("camera 'src' ${WEB_ORIGIN}");
  });
});
