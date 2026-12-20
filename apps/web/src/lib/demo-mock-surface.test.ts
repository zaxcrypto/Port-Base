import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { LANDING_DEMO_SCENES } from "@/features/landing-demo/paths";

const SRC = join(__dirname, "..");
const THIS_TEST = relative(SRC, __filename).replace(/\\/g, "/");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...walk(path));
    else if (/\.(ts|tsx)$/.test(entry)) out.push(path);
  }
  return out;
}

function walkSourceFiles(...dirs: string[]): { rel: string; src: string }[] {
  return dirs.flatMap((dir) => walk(dir)).map((path) => ({
    rel: relative(SRC, path).replace(/\\/g, "/"),
    src: readFileSync(path, "utf8"),
  }));
}

describe("dead demo and legacy send surfaces", () => {
  it("removes the unreferenced landing demos and the superseded send composer/review", () => {
    for (const rel of [
      "app/send-demo.tsx",
      "app/extension-demo.tsx",
      "app/dot-journey.tsx",
      "app/(app)/send/compose.tsx",
      "app/(app)/send/review.tsx",
    ]) {
      expect(existsSync(join(SRC, ...rel.split("/"))), rel).toBe(false);
    }
  });

  it("has no import or source reference that can resurrect those files", () => {
    const needles = ["send-demo", "extension-demo", "dot-journey", 'from "./review"', "send/compose"];
    const offenders: string[] = [];
    for (const file of walkSourceFiles(SRC)) {
      if (file.rel === THIS_TEST) continue;
      if (needles.some((needle) => file.src.includes(needle))) offenders.push(file.rel);
    }
    expect(offenders).toEqual([]);
  });
});

describe("landing demo documents are sealed static previews", () => {
  it("keeps the iframe scene registry exactly in step with the demo routes on disk", () => {
    const demoRoot = join(SRC, "app", "demo");
    const routes = readdirSync(demoRoot)
      .filter((entry) => statSync(join(demoRoot, entry)).isDirectory())
      .sort();
    expect(routes).toEqual([...LANDING_DEMO_SCENES].sort());
    for (const scene of LANDING_DEMO_SCENES) {
      expect(existsSync(join(demoRoot, scene, "page.tsx")), scene).toBe(true);
    }
    const liveScreen = readFileSync(join(SRC, "app", "landing", "live-screen.tsx"), "utf8");
    expect(liveScreen).toContain("landingDemoSrc(scene)");
    expect(liveScreen).not.toMatch(/src=\{["'`]\/demo\//);
  });

  it("contains no direct API, wallet, stream, beacon, or websocket dependency", () => {
    const forbidden = /\bfetch\s*\(|\buseApi\b|\buseLiveWallet\b|\bEventSource\b|\bWebSocket\b|\bsendBeacon\b|["'`]\/api\//;
    const offenders = walkSourceFiles(join(SRC, "app", "demo"), join(SRC, "features", "landing-demo"))
      .filter((file) => forbidden.test(file.src))
      .map((file) => file.rel);
    expect(offenders).toEqual([]);
  });

  it("locks trusted user input while allowing the scripted untrusted playback events", () => {
    const runtime = readFileSync(join(SRC, "features", "landing-demo", "runtime.tsx"), "utf8");
    const frame = readFileSync(join(SRC, "features", "landing-demo", "demo-frame.tsx"), "utf8");
    expect(frame).toContain("<DemoInteractionLock />");
    expect(frame).toContain("inert");
    expect(frame).toContain('display: "contents"');
    expect(runtime).toContain("event.isTrusted");
    expect(runtime).toContain('"auxclick"');
    expect(runtime).toContain("document.addEventListener(type, block, true)");
  });

  it("keeps account-scoped providers and service workers from reviving live reads inside demos", () => {
    const session = readFileSync(join(SRC, "components", "session.tsx"), "utf8");
    const vaults = readFileSync(join(SRC, "features", "vaults", "vault-context.tsx"), "utf8");
    const bridge = readFileSync(join(SRC, "lib", "bridge-context.tsx"), "utf8");
    const telegram = readFileSync(join(SRC, "lib", "telegram-context.tsx"), "utf8");
    const liveWallet = readFileSync(join(SRC, "lib", "use-live-wallet.ts"), "utf8");
    const providers = readFileSync(join(SRC, "components", "providers.tsx"), "utf8");
    expect(session).toContain("if (isLandingDemoPath(pathname)) return;");
    expect(vaults).toContain("if (pathname && isLandingDemoPath(pathname)) return;");
    expect(bridge).toContain("const landingDemo = isLandingDemoPath(pathname ?? \"\");");
    expect(bridge).toContain("setTxStateRaw(landingDemo ? null : loadScopedBridgeState");
    expect(telegram).toContain("if (!state.isTma || landingDemo || tried.current) return;");
    expect(liveWallet).toContain("!isLandingDemoPath(pathname ?? \"\")");
    // The demo seal lives in the shared banner helper now: framed demo documents and the
    // onboarding wizard never see the prompt, and providers routes through that helper.
    const bannerPaths = readFileSync(join(SRC, "lib", "push-banner-paths.ts"), "utf8");
    expect(providers).toContain("if (!pushBannerAllowedOn(pathname ?? \"\")) return null;");
    expect(bannerPaths).toContain("if (isLandingDemoPath(pathname)) return false;");
  });
});

describe("production mock-mode lockdown", () => {
  it("centralizes FAZER_API_MOCKS and legacy DOTS_API_MOCKS behind the production-aware gate", () => {
    const offenders = walkSourceFiles(SRC)
      .filter((file) => !file.rel.endsWith(".test.ts") && !file.rel.endsWith(".test.tsx"))
      .filter((file) => file.rel !== "lib/mock-mode.ts")
      .filter((file) => file.src.includes("process.env.FAZER_API_MOCKS") || file.src.includes("process.env.DOTS_API_MOCKS"))
      .map((file) => file.rel);
    expect(offenders).toEqual([]);
  });
});

describe("real entry points and recovery exits", () => {
  it("keeps landing calls to action on real routes, never demo routes", () => {
    const files = ["app/hero.tsx", "components/site-header.tsx", "components/site-footer.tsx"].map((rel) =>
      readFileSync(join(SRC, ...rel.split("/")), "utf8"),
    );
    for (const src of files) expect(src).not.toMatch(/href=["'`]\/demo\//);
    expect(files[0]).toContain('href="/sign-in"');
    expect(existsSync(join(SRC, "app", "sign-in", "page.tsx"))).toBe(true);
    expect(existsSync(join(SRC, "app", "(app)", "wallet", "page.tsx"))).toBe(true);
  });

  it("keeps error recovery exits on real app routes", () => {
    const error = readFileSync(join(SRC, "app", "error.tsx"), "utf8");
    const globalError = readFileSync(join(SRC, "app", "global-error.tsx"), "utf8");
    expect(error).toContain('window.location.assign("/wallet")');
    expect(globalError).toContain('window.location.assign("/")');
    for (const src of [error, globalError]) expect(src).not.toMatch(/\/demo\/|mock/i);
  });
});
