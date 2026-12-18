import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(path.resolve(__dirname, "..", rel), "utf8");

describe("single smooth boot splash", () => {
  const css = read("app/globals.css");

  it("animates the wordmark shimmer on the compositor, not with background-position", () => {
    const block = css.slice(css.indexOf("@keyframes fazer-wordmark-sweep"), css.indexOf("@media (prefers-reduced-motion: reduce)", css.indexOf("@keyframes fazer-wordmark-sweep")));
    expect(block).toContain("transform: translateX(-100%)");
    expect(block).toContain("animation-delay: var(--shimmer-delay, 0s)");
    expect(block).not.toContain("background-position");
    expect(css).not.toContain("@keyframes fazer-wordmark-shimmer");
  });

  it("disables the shimmer under reduced motion", () => {
    expect(css).toMatch(/prefers-reduced-motion: reduce\)\s*\{\s*\.fazer-wordmark-shimmer::after\s*\{\s*animation: none;/);
  });

  it("shares one shimmer phase across every splash instance", () => {
    const boot = read("components/fazer-boot.tsx");
    expect(boot).toContain("export function useBootShimmerSync");
    expect(boot).toContain("useBootShimmerSync(rootRef)");
    expect(boot).toContain('setProperty("--shimmer-delay"');
    const gate = read("app/tma-gate.tsx");
    expect(gate).toContain("<FazerBootMark />");
    expect(gate).not.toContain("fazer-wordmark-shimmer");
  });
});

describe("no home skeleton before the lock verdict", () => {
  it("the protected layouts fall back to the boot splash only", () => {
    for (const rel of ["app/(app)/layout.tsx", "app/refunds/layout.tsx"]) {
      const src = read(rel);
      expect(src).toContain("<Suspense fallback={<FazerBootScreen />}>");
      expect(src).not.toContain("ShellFrameSkeleton");
      expect(src).not.toContain("cookies");
    }
  });

  it("fades the lock backdrop in over a solid splash-colored root", () => {
    const mfa = read("components/mfa-lock-gate.tsx");
    expect(mfa).toContain("fazer-fade-in-slow");
    expect(read("app/globals.css")).toContain("@keyframes fazer-backdrop-in");
  });
});

describe("Telegram never trusts an optimistic unlock", () => {
  it("the shell gate hands the lock gate a checking state inside Telegram", () => {
    const src = read("components/shell-app-lock-gate.tsx");
    expect(src).toContain("isTelegramWebViewEnvironment");
    expect(src).toMatch(/appLockVerifiedUnlocked\s*\?\s*inTelegram\s*&&\s*bootstrap\.appLockRequired\s*!==\s*false\s*\?\s*"checking"\s*:\s*"unlocked"/);
    expect(src).toContain('inTelegram ? "tma" : "web"');
  });

  it("every Telegram boot surface shares one splash deadline", () => {
    expect(read("lib/boot-timing.ts")).toContain("BOOT_SPLASH_DEADLINE_MS = 5_000");
    expect(read("app/tma-gate.tsx")).toContain("BOOT_SPLASH_DEADLINE_MS");
    expect(read("app/layout.tsx")).toContain("${BOOT_SPLASH_DEADLINE_MS}");
  });
});
