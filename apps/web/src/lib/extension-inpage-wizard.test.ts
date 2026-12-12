import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const readExtension = (path: string) => readFileSync(resolve(process.cwd(), "..", "extension", path), "utf8");

describe("in-page Fazer Send Wizard extension integration", () => {
  it("uses SendForm as the only panel payment UI", () => {
    const panel = read("src/app/panel/panel-app.tsx");
    expect(panel).toContain("<SendForm");
    expect(panel).not.toContain("PanelPay");
    expect(existsSync(resolve(process.cwd(), "src/app/panel/panel-pay.tsx"))).toBe(false);
  });

  it("supports the chromeless modal mode and closes through the extension bridge", () => {
    const panel = read("src/app/panel/panel-app.tsx");
    expect(panel).toContain('params.get("modal") === "1"');
    expect(panel).toContain("postExtensionClose");
    expect(panel).toContain("initialRecipient={validRecipient}");
    expect(panel).toContain("flex h-dvh w-full flex-col overflow-hidden bg-card");
    expect(panel).not.toContain("modal && <Header");
  });

  it("prefills active social recipients into the amount step and keeps sunset platforms on mode", () => {
    const wizard = read("src/app/(app)/send/send-wizard.tsx");
    expect(wizard).toContain("initialRecipient?: { platform: Platform; handle: string } | null");
    expect(wizard).toContain('initialSocialRecipient ? (networkMode === "mainnet" ? "social-asset" : "amount") : "mode"');
    expect(wizard).toContain('useState<SendMode>(initialSocialRecipient ? "social" : "fazer")');
    expect(wizard).toContain("setSelectedMode");
    expect(wizard).toContain("setTypedHandle");
    expect(wizard).toContain("setCheckedHandle");
    expect(wizard).toContain("payments are currently unavailable. Choose another method below.");
    expect(wizard).toContain("disabledPlatformNotice");
  });

  it("keeps plain-view protection on review with one primary action and unified verification", () => {
    const wizard = read("src/app/(app)/send/send-wizard.tsx");
    expect(wizard).toContain("useInPlainView(reviewFooter, onAnotherSite && step === \"review\")");
    expect(wizard).toContain("ref={setReviewFooter}");
    expect(wizard).toContain("const notPlain = onAnotherSite && !reviewPlain");
    expect(wizard).toContain("Something is covering the payment window, so Send waits until it's in plain view.");
    expect(wizard).toContain("Confirm &amp; Send");
    expect(wizard).toContain("<span>Continue on Fazer</span>");
    expect(wizard).toContain("/send/${encodeURIComponent(selectedPlatform)}/${encodeURIComponent(cleanTypedHandle)}");
    expect(wizard).not.toContain("Approve on Fazer");
    expect(wizard).not.toContain("On another site, only a passkey can approve payments directly");
  });

  it("uses the canonical smart-default step-up sheet in frames with occlusion hardening", () => {
    const wizard = read("src/app/(app)/send/send-wizard.tsx");
    expect(wizard).toContain('requestMfaStepUp("send", "Confirm Transfer")');
    expect(wizard).not.toContain("passkeyOnly: onAnotherSite");
    expect(wizard).not.toContain("onAnotherSite: true");
    const modal = read("src/components/mfa-step-up-modal.tsx");
    expect(modal).toContain("useOnAnotherSite");
    expect(modal).toContain("useInPlainView(sheetEl, isOpen && onAnotherSite)");
    expect(modal).toContain("const blockedByOcclusion = onAnotherSite && !sheetPlain");
    expect(modal).toContain("ref={setSheetEl}");
    expect(modal).toContain("if (busy || blockedByOcclusion || isPasskeyCeremonyInFlight()) return;");
    expect(modal).toContain("if (busy || blockedByOcclusion) return;");
    expect(modal).toContain("disabled={busy || blockedByOcclusion}");
    expect(modal).toContain("Something is covering the verification window.");
  });

  it("resolves prefilled send handoff routes behind App Lock", () => {
    const page = read("src/app/(app)/send/[platform]/[handle]/page.tsx");
    expect(page).toContain("export const instant = false");
    expect(page).toContain("const { platform, handle } = await params");
    expect(page).toContain("decodeURIComponent(handle)");
    expect(page).toContain("linkRecipient(platform, decodedHandle)");
    expect(page).toContain("HANDLE_PATTERNS[linked.platform].test(linked.handle)");
    expect(page).toContain("initialRecipient={validRecipient}");
    const client = read("src/app/(app)/send/send-page-client.tsx");
    expect(client).toContain("initialRecipient?: { platform: Platform; handle: string } | null");
    expect(client).toContain("<SendForm passkeyAbove={passkeyAbove} initialRecipient={initialRecipient} />");
    const session = read("src/components/session.tsx");
    expect(session).not.toContain('pathname === "/send"');
    expect(session).not.toContain('pathname.startsWith("/send")');
  });

  it("routes extension social approval through the intent panel", () => {
    const wizard = read("src/app/(app)/send/send-wizard.tsx");
    expect(wizard).toContain('fetch("/api/verify/intents"');
    expect(wizard).toContain("setActiveVerifyIntent");
    expect(wizard).toContain("<VerifyIntentView");
    expect(wizard).toContain("onResult={handleVerifyResult}");
    expect(wizard).not.toContain("Approve on Fazer");
    expect(wizard).not.toContain("On another site, only a passkey can approve payments directly");
  });

  it("keeps the global frame allowlist strict while embedded and orb routes allow any secure embedding site without X-Frame-Options", () => {
    const config = read("next.config.ts");
    expect(config).toContain("frame-ancestors 'self' chrome-extension: https://web.telegram.org https://*.telegram.org");
    expect(config).toContain("frame-ancestors 'self' chrome-extension: https:");
    for (const route of [
      "/verify/:path*",
      "/panel/:path*",
      "/wallet/:path*",
      "/send/:path*",
      "/claim/:path*",
      "/refunds/:path*",
      "/chat/:path*",
      "/settings/:path*",
      "/bridge/:path*",
      "/gateway/:path*",
      "/vaults/:path*",
      "/profile/:path*",
      "/receive/:path*",
    ]) {
      expect(config).toContain(`"${route}"`);
    }
    expect(config).not.toContain("X-Frame-Options");
    expect(config).toContain("publickey-credentials-get=(self)");
    expect(config).toContain("publickey-credentials-create=(self)");
    expect(config).toContain("clipboard-write=(self)");
  });

  it("uses the fazer message protocol with exact chrome-extension ancestor validation", () => {
    const ready = read("src/lib/use-extension-ready.ts");
    expect(ready).toContain('{ type: "fazer/ready" }');
    expect(ready).toContain('{ type: "fazer/close" }');
    expect(ready).toContain('origin?.startsWith("chrome-extension://")');
    expect(ready).not.toContain('"*"');
    const floating = read("src/lib/use-floating-button.ts");
    expect(floating).toContain("fazer/floating/get");
    // The orb always toggles the in-page floating wallet: no open-in protocol survives anywhere.
    expect(floating).not.toContain("open-in");
    expect(floating).not.toContain("dots/floating");
  });

  it("the extension modal strictly validates source and origin and grants only needed iframe capabilities", () => {
    const modal = readExtension("src/pay-modal.ts");
    expect(modal).toContain("event.source !== frame.contentWindow");
    expect(modal).toContain("event.origin !== extensionOrigin");
    expect(modal).toContain("publickey-credentials-get 'src' ${WEB_ORIGIN}");
    expect(modal).toContain("publickey-credentials-create 'src' ${WEB_ORIGIN}");
    expect(modal).toContain("clipboard-write 'src' ${WEB_ORIGIN}");
    expect(modal).toContain('attachShadow({ mode: "closed" })');
  });

  it("unlocks an existing fazer.pro sign-in with one tap of the Storage Access API", () => {
    const signIn = read("src/app/panel/panel-sign-in.tsx");
    expect(signIn).toContain("useStorageAccess");
    expect(signIn).toContain("Use your Fazer sign-in");
    expect(signIn).toContain("storage.request()");
    const hook = read("src/lib/use-storage-access.ts");
    expect(hook).toContain("document.hasStorageAccess");
    expect(hook).toContain("document.requestStorageAccess");
  });

  it("signs in with Fazer's own neutral Google button, never the G on a bright theme button", () => {
    const signIn = read("src/app/panel/panel-sign-in.tsx");
    expect(signIn).toContain("border border-slate-200 bg-white text-slate-900 shadow-sm hover:bg-slate-50");
    expect(signIn).toContain("dark:border-white/[0.14] dark:bg-white/[0.08] dark:text-white dark:hover:bg-white/[0.12]");
    expect(signIn).toContain("Continue with Google");
    expect(signIn).toContain("Sign in to Fazer");
    expect(signIn).not.toContain('size="xl"');
    // The Google G only ever sits on the neutral pill: no element carries it on the theme button.
    for (const line of signIn.split("\n")) {
      expect(!(line.includes("bg-theme-btn") && line.includes("GoogleLogo"))).toBe(true);
    }
  });

  it("frames the modal sign-in like the Send wizard: Paying pill, close button, compact body", () => {
    const signIn = read("src/app/panel/panel-sign-in.tsx");
    expect(signIn).toContain("Paying @{handle}");
    expect(signIn).toContain("/brand/${platform}.svg");
    expect(signIn).toContain('aria-label="Close"');
    expect(signIn).toContain("h-12");
    expect(signIn).not.toContain("picks it up when you come back");
    const panel = read("src/app/panel/panel-app.tsx");
    expect(panel).not.toContain("px-5 pt-4 pb-5");
  });

  it("the modal card matches the wizard surface tokens and dimensions", () => {
    const modal = readExtension("src/pay-modal.ts");
    expect(modal).toContain("align-items: flex-end");
    expect(modal).toContain("min(82dvh, 680px)");
    expect(modal).toContain("translateY(100%)");
    expect(modal).toContain("data-open");
    expect(modal).toContain("data-closing");
    expect(modal).toContain("transitionend");
    expect(modal).toContain("#0d0916");
    expect(modal).toContain("border-radius: 36px 36px 0 0");
    expect(modal).toContain("border-bottom-left-radius: 0");
    expect(modal).toContain("border-bottom-right-radius: 0");
    const panel = read("src/app/panel/panel-app.tsx");
    expect(panel).toContain("panel-no-scrollbars rounded-t-[36px] flex h-dvh w-full flex-col overflow-hidden bg-card");
    expect(panel).toContain("h-1.5 w-12");
    expect(panel).toContain("bg-slate-300 dark:bg-slate-700");
  });

  it("syncs only non-sensitive theme, palette, and boolean sign-in state", () => {
    const sync = readExtension("src/fazer-sync.ts");
    expect(sync).toContain("window.top !== window.self");
    expect(sync).toContain('safeLocalStorage("fazer:active_user_id")');
    expect(sync).toContain("Boolean(safeLocalStorage");
    expect(sync).toContain("MutationObserver");
    expect(sync).not.toContain("document.cookie");
    expect(sync).not.toContain("postMessage");
    expect(sync).not.toContain("authorization");

    const build = readExtension("build.mjs");
    expect(build).toContain("src/fazer-sync.ts");
    expect(build).toContain("content_scripts");
    expect(build).toContain("fazer-sync.js");

    const bridge = readExtension("src/settings-bridge.ts");
    expect(bridge).toContain("isSyncMessage(message)");
    expect(bridge).toContain("typeof message.signedIn === \"boolean\"");
    expect(bridge).toContain("FAZER_THEME");
    expect(bridge).not.toContain("document.cookie");

    const webSync = read("src/lib/use-extension-sync.ts");
    expect(webSync).toContain('type: "fazer/sync"');
    expect(webSync).toContain('origin?.startsWith("chrome-extension://")');
    expect(webSync).toContain('window.parent.postMessage');
    expect(webSync).not.toContain('"*"');
    expect(webSync).not.toContain("userId");
    expect(webSync).not.toContain("token:");
    expect(webSync).not.toContain("accessToken");

    for (const file of ["src/float.ts", "src/popup.ts", "src/panel.ts", "src/content.ts", "src/pay-modal.ts"]) {
      const source = readExtension(file);
      expect(source, file).toContain("SYNC_KEY");
      expect(source, file).not.toContain("document.cookie");
    }
  });

  it("silently auto-unlocks granted storage access and refreshes without a stale inflight 401", () => {
    const hook = read("src/lib/use-storage-access.ts");
    expect(hook).toContain("document.hasStorageAccess");
    expect(hook).toContain('navigator.permissions?.query({ name: "storage-access" as PermissionName })');
    expect(hook).toContain("document.requestStorageAccess");
    expect(hook).toContain('window.addEventListener("focus", focus)');
    expect(hook).toContain('document.addEventListener("visibilitychange", visible)');
    expect(hook).toContain("onGrantedRef.current?.()");

    const shared = read("src/lib/api/shared-fetch.ts");
    expect(shared).toContain('credentials: "include"');
    expect(shared).toContain("dropInflight");
    expect(shared).toContain("inflight.delete(key)");

    const panel = read("src/app/panel/panel-app.tsx");
    expect(panel).toContain('invalidateSharedFetch("/api/me", { dropInflight: true })');
    expect(panel).toContain("useExtensionSync");
    expect(panel).toContain('params.get("hint") === "signed-in"');

    const signIn = read("src/app/panel/panel-sign-in.tsx");
    expect(signIn).toContain("Unlock your Fazer session");
    expect(signIn).toContain("Signed in on fazer.pro. One tap connects it here.");
    expect(signIn).toContain("Your browser blocked session access here. Open Fazer in a tab or use the toolbar popup.");
    expect(signIn).toContain("Sign in to Fazer");
    expect(signIn).not.toContain("Create your Fazer wallet");
  });

  it("keeps every bridge strict about source and origin and uses Arc Cyan FDS defaults", () => {
    const float = readExtension("src/float.ts");
    expect(float).toContain("ALLOWED_EMBED_ORIGINS.has(parentOrigin)");
    expect(float).toContain("event.source !== frame.contentWindow");
    expect(float).toContain("event.origin !== WEB_ORIGIN");

    const theme = read("src/app/panel/panel-theme.tsx");
    expect(theme).toContain('type: "fazer/theme"');
    expect(theme).toContain("event.source !== window.parent");
    expect(theme).toContain("event.origin !== frame");
    expect(theme).toContain("Object.keys(data).length === 3");
    expect(theme).not.toContain("panel-frame");
    expect(theme).not.toContain('"*"');

    const modal = readExtension("src/pay-modal.ts");
    expect(modal).toContain('attachShadow({ mode: "closed" })');
    expect(modal).toContain("sync.theme");

    const payButton = readExtension("src/pay-button.ts");
    const content = readExtension("src/content.ts");
    for (const source of [payButton, content]) {
      expect(source).toContain("var(--fazer-sphere");
      expect(source).toContain("var(--fazer-ring");
      expect(source).toContain("applyBrandVars");
      expect(source).toContain("FAZER_LOGO_PALETTE");
      expect(source).not.toContain("#315cff");
    }
    expect(content).toContain("var(--fazer-surface-card");
    expect(content).toContain("var(--fazer-accent-rgb, 49 92 255)");
    expect(content).toContain("SURFACE_THEMES[sync.theme]");

    for (const file of ["public/panel.html", "public/popup.html", "public/float.html"]) {
      const shell = readExtension(file);
      expect(shell, file).toContain('src="fazer-icon-3d.svg"');
      expect(shell, file).toContain('<span class="boot-wordmark">Fazer</span>');
      expect(shell, file).not.toContain("#315cff");
      expect(shell, file).not.toContain("#8ea7ff");
    }
  });
  it("returns extension Google sign-in through a clean auth-complete tab", () => {
    const signIn = read("src/app/panel/panel-sign-in.tsx");
    expect(signIn).toContain('"/sign-in?next=/panel/auth-complete"');
    const complete = read("src/app/panel/auth-complete/auth-complete-view.tsx");
    expect(complete).toContain("FazerMark3D");
    expect(complete).toContain("You&apos;re signed in to Fazer");
    expect(complete).toContain("You can close this tab and return to X.");
    expect(complete).toContain("Close tab");
    expect(complete).toContain("window.location.origin");
    expect(complete).not.toContain('"*"');
    expect(complete).not.toContain("WalletShell");
    expect(complete).not.toContain("TokenChainList");
    expect(complete).not.toContain("AppShell");
    expect(complete).not.toContain("TabBar");
  });

  it("refreshes the waiting panel on the non-sensitive auth-complete signal", () => {
    const panel = read("src/app/panel/panel-app.tsx");
    expect(panel).toContain("EXT_AUTH_COMPLETE_STORAGE_KEY");
    expect(panel).toContain("EXT_AUTH_COMPLETE_CHANNEL");
    expect(panel).toContain('window.addEventListener("storage", onStorage)');
    expect(panel).toContain("invalidateSharedFetch(\"/api/me\", { dropInflight: true })");
    const session = read("src/components/session.tsx");
    expect(session).toContain('pathname === "/panel/auth-complete"');
  });
});
