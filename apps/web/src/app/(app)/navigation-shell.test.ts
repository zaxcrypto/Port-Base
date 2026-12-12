import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Permanent guard for the instant-navigation architecture: every protected shell
// route lives inside the persistent (app) group layout (so the nav rail and quick
// actions column never re-mount on navigation), and every route carries a loading
// boundary that paints a middle-column skeleton - never a full-screen splash.

const SRC = join(__dirname, "..", "..");
const GROUP = join(SRC, "app", "(app)");

const SHELL_ROUTES = ["activity", "bridge", "chat", "gateway", "profile", "send", "settings", "swap", "vaults", "wallet"] as const;
const EXTRA_LOADING_ROUTES = [join(SRC, "app", "refunds"), join(SRC, "app", "claim")] as const;

function read(path: string): string {
  return readFileSync(path, "utf8");
}

describe("persistent shell architecture", () => {
  it("keeps every shell route inside the (app) route group", () => {
    for (const route of SHELL_ROUTES) {
      expect(read(join(GROUP, route, "page.tsx")).length, `${route}/page.tsx must exist inside (app)`).toBeGreaterThan(0);
    }
  });

  it("renders the shell chrome and server guards exactly once in the shared group layout", () => {
    const groupLayout = read(join(GROUP, "layout.tsx"));
    expect(groupLayout).toContain("AppShell");
    expect(groupLayout).toContain("ShellBootstrapProvider");
    // Both server guards run once per cold entry in the persistent group layout.
    expect(groupLayout).toContain("redirectIfSetupIncomplete");
    expect(groupLayout).toContain("readProtectedShellBootstrap");
    // Per-route layouts must not exist: any reintroduced layout re-runs its server
    // work on every navigation, re-creating the per-route waterfall this architecture
    // eliminated. Setup completion is monotonic and mid-session locking is already
    // enforced by the client ShellAppLockGate plus every APIs own lock checks, so no
    // protection is lost.
    for (const route of SHELL_ROUTES) {
      expect(existsSync(join(GROUP, route, "layout.tsx")), `${route}/layout.tsx must not exist - guards live in the group layout`).toBe(false);
    }
  });

  it("registers every shell route in the session provider's protected shell prefixes", () => {
    // Routes missing from PROTECTED_SHELL_PREFIXES fall into the session provider's
    // RouteAppLockGate branch: every navigation mounts a fresh AppLockGate whose checking
    // state is a full-screen FazerBootScreen, and the branch switch unmounts the entire
    // shell (nav rail, aside, streams, scroll state) in both directions. Shell routes are
    // already locked by the persistent ShellAppLockGate, so they must all be listed here.
    const sessionSrc = read(join(SRC, "components", "session.tsx"));
    const prefixesBlock = sessionSrc.match(/PROTECTED_SHELL_PREFIXES = \[([\s\S]*?)\] as const/);
    expect(prefixesBlock, "session.tsx must define PROTECTED_SHELL_PREFIXES").not.toBeNull();
    for (const route of SHELL_ROUTES) {
      expect(prefixesBlock?.[1], `"/${route}" must be a protected shell prefix`).toContain(`"/${route}"`);
    }
    // Standalone routes that render their own protected AppShell must be listed too,
    // for the same reason: the RouteAppLockGate branch would mount a second AppLockGate
    // on top of theirs and flash the boot splash on every visit.
    for (const route of ["claim", "refunds"] as const) {
      expect(prefixesBlock?.[1], `"/${route}" must be a protected shell prefix`).toContain(`"/${route}"`);
    }
  });

  it("never routes a signed-in shell through the public '/' route", () => {
    // "/" runs a dynamic server render (connection + session lookup + redirect("/wallet")),
    // and app/loading.tsx renders the full-screen FazerBootScreen while that round-trip is
    // in flight - so any in-app link or redirect to "/" flashes the boot splash. Signed-in
    // sessions always land on /wallet, so shell chrome must target it directly.
    const appNav = read(join(SRC, "components", "app-nav.tsx"));
    expect(appNav).not.toContain('href="/"');
    expect(appNav).not.toContain('push("/")');
    const chatView = read(join(SRC, "features", "chat", "chat-page-view.tsx"));
    expect(chatView).not.toContain('replace("/")');
    // The server redirect itself must stay: "/" is still the marketing entry for signed-out users.
    const home = read(join(SRC, "app", "page.tsx"));
    expect(home).toContain('redirect("/wallet")');
  });

  it("gives standalone protected shells their own server bootstrap", () => {
    // Without a ShellBootstrapProvider the mounted ShellAppLockGate starts in "checking"
    // and flashes the full-screen FazerBootScreen on every entry.
    const refundsLayout = read(join(SRC, "app", "refunds", "layout.tsx"));
    expect(refundsLayout).toContain("ShellBootstrapProvider");
    expect(refundsLayout).toContain("readProtectedShellBootstrap");
  });
});

describe("reload first-paint", () => {
  const BOOTSTRAP_LAYOUTS = [join(GROUP, "layout.tsx"), join(SRC, "app", "refunds", "layout.tsx")] as const;

  it("keeps the boot splash as the only fallback while the bootstrap reads resolve", () => {
    // The reads live inside an inner Suspense boundary so the layout itself never blocks, but its
    // fallback is the boot splash for every request: a home-chrome skeleton painted before the
    // lock verdict flashed in front of the lock screen for App Lock users.
    for (const file of BOOTSTRAP_LAYOUTS) {
      const layout = read(file);
      expect(layout, `${file} must wrap the bootstrap reads in Suspense`).toContain("<Suspense");
      expect(layout).toContain("BootstrappedShell");
      expect(layout).not.toContain("ShellFrameSkeleton");
      expect(layout).not.toContain("hasSessionCookie");
      expect(layout).toContain("<Suspense fallback={<FazerBootScreen />}>");
      // The bootstrap await must live inside BootstrappedShell (behind Suspense),
      // never at the layout's top level where it held the root splash up.
      const bootstrapFn = layout.indexOf("function BootstrappedShell");
      const guardAwait = layout.indexOf("readProtectedShellBootstrap()");
      expect(bootstrapFn).toBeGreaterThan(-1);
      expect(guardAwait, "readProtectedShellBootstrap() must be called inside BootstrappedShell").toBeGreaterThan(bootstrapFn);
    }
  });

  it("keeps the root loading boundary as the cold-boot splash", () => {
    const rootLoading = read(join(SRC, "app", "loading.tsx"));
    expect(rootLoading).toContain("FazerBootScreen");
  });

  it("keeps the shell-frame skeleton free of session reads and private data", () => {
    const frame = read(join(SRC, "components", "shell-frame-skeleton.tsx"));
    expect(frame).toContain("data-shell-frame-skeleton");
    expect(frame).toContain("RouteSkeleton");
    // Static chrome only: no client hooks, no cookies/session - safe to paint pre-auth.
    expect(frame).not.toMatch(/use client|cookies|getRequestSession|readProtectedShellBootstrap|initialUser/);
  });
});

describe("middle-column loading boundaries", () => {
  it("provides a loading.tsx for the group and every shell route", () => {
    const targets = [GROUP, ...SHELL_ROUTES.map((r) => join(GROUP, r)), ...EXTRA_LOADING_ROUTES];
    for (const dir of targets) {
      const loading = read(join(dir, "loading.tsx"));
      expect(loading, `${dir}/loading.tsx must render the middle-column skeleton`).toContain("RouteSkeleton");
    }
  });

  it("never renders a full-screen splash or shell chrome in a loading boundary", () => {
    const targets = [GROUP, ...SHELL_ROUTES.map((r) => join(GROUP, r)), ...EXTRA_LOADING_ROUTES];
    for (const dir of targets) {
      const loading = read(join(dir, "loading.tsx"));
      expect(loading, `${dir}/loading.tsx must not boot-splash`).not.toMatch(/FazerBootScreen|fixed inset-0|RailNav|AsideQuickStart/);
    }
  });

  it("marks the skeleton as middle-column content only", () => {
    const skeleton = read(join(SRC, "components", "route-skeleton.tsx"));
    expect(skeleton).toContain("data-route-skeleton");
    expect(skeleton).not.toMatch(/FazerBootScreen|fixed inset-0/);
    // No rail chrome: the skeleton must only shape the content column.
    expect(skeleton).not.toContain("RailNav");
    expect(skeleton).not.toContain("AsideQuickStart");
  });
});
