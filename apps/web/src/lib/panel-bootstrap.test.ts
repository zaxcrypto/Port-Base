import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dedupedJsonMeta, resetSharedFetchForTest } from "./api/shared-fetch";
import { resolvePanelBootState, type PanelBootInput } from "./panel-bootstrap";
import { ensureStorageAccessBeforeBoot, resetStorageAccessProbeCacheForTests } from "./use-storage-access";

const base: PanelBootInput = {
  hydrated: true,
  onAnotherSite: false,
  storageChecking: false,
  storageBlocked: false,
  postUnlockRefreshing: false,
  sessionStatus: "signed-out",
  needsPassword: false,
};

const readWeb = (path: string) => readFileSync(join(__dirname, "..", path), "utf8");
const readWebRoot = (path: string) => readFileSync(join(__dirname, "..", "..", path), "utf8");
const readExtension = (path: string) => readFileSync(join(__dirname, "..", "..", "..", "extension", path), "utf8");

describe("panel deterministic bootstrap", () => {
  it("stays bootstrapping across every pending state", () => {
    expect(resolvePanelBootState({ ...base, hydrated: false })).toBe("bootstrapping");
    expect(resolvePanelBootState({ ...base, onAnotherSite: true, storageChecking: true })).toBe("bootstrapping");
    expect(resolvePanelBootState({ ...base, postUnlockRefreshing: true })).toBe("bootstrapping");
    expect(resolvePanelBootState({ ...base, sessionStatus: "loading" })).toBe("bootstrapping");
  });

  it("renders the ready shell optimistically while the session revalidates with a cached user", () => {
    // Cache-first boot: a browser holding a verified session summary skips the second boot screen
    // and renders the shell (whose own skeletons carry the loading state) during revalidation.
    expect(resolvePanelBootState({ ...base, sessionStatus: "loading", optimisticSignedIn: true })).toBe("ready");
    expect(
      resolvePanelBootState({ ...base, sessionStatus: "loading", optimisticSignedIn: true, onAnotherSite: true, storageChecking: true }),
    ).toBe("ready");
    // A post-unlock revalidation never regresses the cached-user fast path: the cache existing at
    // all proves storage and cookies reach this frame, so the refresh is confirmatory background
    // work - regressing to the boot screen here was the close-and-reopen stall.
    expect(
      resolvePanelBootState({ ...base, sessionStatus: "loading", optimisticSignedIn: true, postUnlockRefreshing: true }),
    ).toBe("ready");
    // Without a cached user nothing changes: strict bootstrapping, no optimistic shell.
    expect(resolvePanelBootState({ ...base, sessionStatus: "loading", optimisticSignedIn: false })).toBe("bootstrapping");
    // Optimism never bypasses hydration or a terminal state.
    expect(resolvePanelBootState({ ...base, hydrated: false, sessionStatus: "loading", optimisticSignedIn: true })).toBe("bootstrapping");
    expect(resolvePanelBootState({ ...base, sessionStatus: "mfa-required", optimisticSignedIn: true })).toBe("locked");
    expect(resolvePanelBootState({ ...base, sessionStatus: "signed-out", optimisticSignedIn: true })).toBe("signed_out");
  });

  it("resolves terminal states directly once settled", () => {
    expect(resolvePanelBootState({ ...base, sessionStatus: "signed-in" })).toBe("ready");
    expect(resolvePanelBootState({ ...base, sessionStatus: "signed-in", needsPassword: true })).toBe("setup_required");
    // A confirmed session never re-enters bootstrapping while the confirmatory post-grant refetch
    // is still in flight - only negative or unknown answers wait on it.
    expect(resolvePanelBootState({ ...base, sessionStatus: "signed-in", postUnlockRefreshing: true })).toBe("ready");
    expect(resolvePanelBootState({ ...base, sessionStatus: "mfa-required", postUnlockRefreshing: true })).toBe("locked");
    expect(resolvePanelBootState({ ...base, sessionStatus: "signed-out", postUnlockRefreshing: true })).toBe("bootstrapping");
    expect(resolvePanelBootState({ ...base, sessionStatus: "mfa-required" })).toBe("locked");
    expect(resolvePanelBootState({ ...base, onAnotherSite: true, storageBlocked: true })).toBe("needs_storage_unlock");
    expect(resolvePanelBootState(base)).toBe("signed_out");
  });

  it("uses one official branded loader in every extension shell without placeholder blocks", () => {
    for (const file of ["public/float.html", "public/popup.html", "public/panel.html"]) {
      const shell = readExtension(file);
      expect(shell.match(/class="boot"/g)).toHaveLength(1);
      expect(shell).toContain('href="boot.css"');
      // The shell preconnects to the site while its script loads, so the iframe's document
      // fetch never pays the connection handshake up front (substituted at build time).
      expect(shell).toContain('rel="preconnect" href="__WEB_ORIGIN__"');
      expect(shell).toContain('src="fazer-icon-3d.svg"');
      expect(shell).toContain('<span class="boot-wordmark">Fazer</span>');
      expect(shell).toContain('aria-label="Loading Fazer"');
      expect(shell).toContain("scrollbar-gutter: auto");
      expect(shell).toContain("scrollbar-width: none");
      expect(shell).not.toContain('class="skeleton"');
      expect(shell).not.toContain('class="splash"');
      expect(shell).not.toContain('svg class="dot"');
      expect(shell).not.toContain("sk-keypad");
    }
    const css = readExtension("public/boot.css");
    expect(css).toContain('data-theme="dark"');
    expect(css).toContain("prefers-reduced-motion: reduce");
    expect(css).toContain("body.ready .boot");
    expect(css).toContain("fazer-wordmark-shimmer 2.6s");
    expect(readExtension("build.mjs")).toContain('cpSync("../web/public/brand/fazer-icon-3d.svg", "dist/fazer-icon-3d.svg")');
  });

  it("reuses the canonical web boot screen with live status progression for modal fallbacks", () => {
    const panel = readWeb("app/panel/panel-app.tsx");
    const loaders = panel.slice(panel.indexOf("function ModalSkeleton"), panel.indexOf("function BackBar"));
    expect(loaders).toContain("statusSteps={statusSteps}");
    expect(loaders).toContain("Verifying @${handle}...");
    expect(loaders).toContain("Checking wallet session...");
    expect(loaders).toContain("Almost complete...");
    expect(loaders).toContain("return <FazerBootScreen embedded />;");
    expect(loaders).not.toContain("<Skeleton");
    const boot = readWeb("components/fazer-boot.tsx");
    expect(boot).toContain('src="/brand/fazer-icon-3d.svg?v=2"');
    // Brand assets revalidate hourly so browsers never pin a stale logo or palette sprite.
    const nextConfig = readWebRoot("next.config.ts");
    expect(nextConfig).toContain('source: "/brand/:path*"');
    expect(nextConfig).toContain("public, max-age=3600, must-revalidate");
    expect(nextConfig).not.toMatch(/\/brand\/:path\*[\s\S]*?immutable/);
    expect(boot).toContain("fazer-wordmark-shimmer");
    expect(boot).toContain("statusSteps?: readonly string[]");
    expect(boot).toMatch(/>\s*Fazer\s*</);
    expect(panel).toContain('useExtensionReady(bootState !== "bootstrapping" && !(modal && bootState === "ready"))');
    const reveal = readExtension("src/frame-reveal.ts");
    expect(reveal).toContain("event.source !== frame.contentWindow || event.origin !== webOrigin");
    expect(reveal).toContain("if (isReady(event.data)) reveal()");
  });

  it("keeps panel refresh event-driven with zero polling interval", () => {
    const panel = readWeb("app/panel/panel-app.tsx");
    expect(panel).not.toContain("setInterval");
    expect(panel).toContain("BroadcastChannel(EXT_AUTH_COMPLETE_CHANNEL)");
    expect(panel).toContain('window.addEventListener("storage", onStorage)');
    expect(panel).toContain('window.addEventListener("message", onMessage)');
    expect(panel).toContain("resolvePanelBootState");
  });

  it("preflights storage access, wires MFA extension readiness, and avoids double boot screens", () => {
    const session = readWeb("components/session.tsx");
    expect(session).toContain("framedOnAnotherSite");
    expect(session).toContain("Promise.all([ensureStorageAccessBeforeBoot(), refresh()])");
    expect(session).toContain('useExtensionReady(activeGate === "mfa" || activeGate === "2sv")');
    expect(session).toContain('pathname !== "/panel" && session.status === "loading"');
    const gate = readWeb("components/app-lock-gate.tsx");
    expect(gate).toContain('useExtensionReady(state.kind === "locked")');
  });

  it("bounds hanging storage access probes and session fetches within timeoutMs", async () => {
    resetStorageAccessProbeCacheForTests();
    const prevDoc = Object.getOwnPropertyDescriptor(globalThis, "document");
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: { hasStorageAccess: () => new Promise<boolean>(() => {}) },
    });
    try {
      const result = await ensureStorageAccessBeforeBoot(20);
      expect(result).toEqual({ hasAccess: false, autoUnlocked: false });
    } finally {
      resetStorageAccessProbeCacheForTests();
      if (prevDoc) Object.defineProperty(globalThis, "document", prevDoc);
      else Reflect.deleteProperty(globalThis, "document");
    }

    resetSharedFetchForTest();
    const prevFetch = globalThis.fetch;
    globalThis.fetch = (() => new Promise(() => {})) as unknown as typeof fetch;
    try {
      const fetched = await dedupedJsonMeta("/api/me", { timeoutMs: 20 });
      expect(fetched).toEqual({ status: 0, data: null, errorBody: null });
    } finally {
      resetSharedFetchForTest();
      globalThis.fetch = prevFetch;
    }
  });

  it("fail-opens past the boot deadline instead of hanging on the splash forever", () => {
    const base = {
      hydrated: true,
      onAnotherSite: false,
      storageChecking: false,
      storageBlocked: null,
      postUnlockRefreshing: false,
      needsPassword: false,
    } as const;
    // A session fetch that never settles holds bootstrapping before the deadline...
    expect(resolvePanelBootState({ ...base, sessionStatus: "loading" })).toBe("bootstrapping");
    // ...but resolves to an actionable sign-in surface once it passes.
    expect(resolvePanelBootState({ ...base, sessionStatus: "loading", bootDeadlinePassed: true })).toBe("signed_out");
    // Unhydrated and stuck storage probes also fail open past the deadline.
    expect(resolvePanelBootState({ ...base, hydrated: false, sessionStatus: "loading", bootDeadlinePassed: true })).toBe("signed_out");
    expect(resolvePanelBootState({ ...base, onAnotherSite: true, storageChecking: true, sessionStatus: "signed-out", bootDeadlinePassed: true })).toBe("signed_out");
    // A stuck post-unlock refresh fails open too.
    expect(resolvePanelBootState({ ...base, postUnlockRefreshing: true, sessionStatus: "signed-out", bootDeadlinePassed: true })).toBe("signed_out");
    // Whatever is genuinely known still wins past the deadline.
    expect(resolvePanelBootState({ ...base, sessionStatus: "signed-in", bootDeadlinePassed: true })).toBe("ready");
    expect(resolvePanelBootState({ ...base, sessionStatus: "mfa-required", bootDeadlinePassed: true })).toBe("locked");
    // A blocked third-party-storage user lands on the unlock surface, not signed_out.
    expect(resolvePanelBootState({ ...base, onAnotherSite: true, storageBlocked: true, sessionStatus: "loading", bootDeadlinePassed: true })).toBe("needs_storage_unlock");
    // The optimistic signed-in cache still short-circuits to ready, deadline or not.
    expect(resolvePanelBootState({ ...base, sessionStatus: "loading", optimisticSignedIn: true, bootDeadlinePassed: true })).toBe("ready");
    // PanelApp arms the deadline and passes it through.
    const app = readWeb("app/panel/panel-app.tsx");
    expect(app).toContain("setBootDeadlinePassed(true), 6000");
    expect(app).toContain("bootDeadlinePassed,");
  });

  it("keeps the amount balance interactive while wallet loading and marks api me responses no-store", () => {
    const wizard = readWeb("app/(app)/send/send-wizard.tsx");
    expect(wizard).toContain('balanceSlot === "loading" ? (');
    expect(wizard).toContain('<Skeleton className="inline-block h-3.5 w-12 rounded-full align-middle" />');
    const me = readWeb("app/api/me/route.ts");
    expect(me).toContain("function noStore(res: Response)");
    expect(me).toContain('res.headers.set("Cache-Control", "private, no-store")');
    expect(me).toContain("return noStore(authSession);");
    expect(me).toContain("return noStore(limited);");
  });
});
