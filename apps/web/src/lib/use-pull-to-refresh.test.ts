import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  dampenPullDistance,
  MAX_PULL_PX,
  PULL_THRESHOLD_PX,
  shouldEngagePull,
} from "./use-pull-to-refresh";
import { MANUAL_REFRESH_COOLDOWN_MS } from "./use-live-wallet";

const SRC = join(__dirname, "..");

describe("dampenPullDistance (rubber band)", () => {
  it("is 0 for no pull or upward drags", () => {
    expect(dampenPullDistance(0)).toBe(0);
    expect(dampenPullDistance(-40)).toBe(0);
  });

  it("grows monotonically and tracks the finger at first", () => {
    const p30 = dampenPullDistance(30);
    const p60 = dampenPullDistance(60);
    const p120 = dampenPullDistance(120);
    expect(p30).toBeGreaterThan(0);
    expect(p60).toBeGreaterThan(p30);
    expect(p120).toBeGreaterThan(p60);
  });

  it("never exceeds the max pull cap no matter how far the user drags", () => {
    expect(dampenPullDistance(400)).toBeLessThanOrEqual(MAX_PULL_PX);
    expect(dampenPullDistance(2000)).toBeLessThanOrEqual(MAX_PULL_PX);
    expect(dampenPullDistance(Number.MAX_SAFE_INTEGER)).toBeLessThanOrEqual(MAX_PULL_PX);
  });
});

describe("shouldEngagePull (gesture gating)", () => {
  it("engages only at the very top, dragging down, vertical-dominant", () => {
    expect(shouldEngagePull({ scrollTop: 0, deltaY: 40 })).toBe(true);
    expect(shouldEngagePull({ scrollTop: -4, deltaY: 40 })).toBe(true); // iOS rubber-band
  });

  it("ignores pulls while scrolled down", () => {
    expect(shouldEngagePull({ scrollTop: 50, deltaY: 60 })).toBe(false);
    expect(shouldEngagePull({ scrollTop: 1, deltaY: 60 })).toBe(false);
  });

  it("ignores upward, tiny, or diagonal drags", () => {
    expect(shouldEngagePull({ scrollTop: 0, deltaY: 0 })).toBe(false);
    expect(shouldEngagePull({ scrollTop: 0, deltaY: -30 })).toBe(false);
    expect(shouldEngagePull({ scrollTop: 0, deltaY: 5 })).toBe(false);
    expect(shouldEngagePull({ scrollTop: 0, deltaY: 12 })).toBe(false);
    expect(shouldEngagePull({ scrollTop: 0, deltaY: 20, deltaX: 16 })).toBe(false);
  });

  it("ignores horizontal-dominant drags (carousels still work)", () => {
    expect(shouldEngagePull({ scrollTop: 0, deltaY: 30, deltaX: 60 })).toBe(false);
  });

  it("never engages while a sheet/modal is open", () => {
    expect(shouldEngagePull({ scrollTop: 0, deltaY: 60, disabled: true })).toBe(false);
  });
});

describe("refresh protection constants", () => {
  it("client cooldown is 15 seconds", () => {
    expect(MANUAL_REFRESH_COOLDOWN_MS).toBe(15_000);
  });

  it("pull threshold sits inside the damped range", () => {
    expect(PULL_THRESHOLD_PX).toBeGreaterThanOrEqual(56);
    expect(PULL_THRESHOLD_PX).toBeLessThan(MAX_PULL_PX);
  });
});

describe("backend wallet refresh rate limit", () => {
  const route = readFileSync(join(SRC, "app/api/wallet/refresh/route.ts"), "utf8");

  it("enforces a per-user 10s burst cap plus the 12/min bucket", () => {
    expect(route).toContain("wallet-refresh:${user.id}:burst");
    expect(route).toContain("1, 10_000");
    expect(route).toContain("wallet-refresh:${user.id}`");
  });
});

describe("client refresh path protections", () => {
  const live = readFileSync(join(SRC, "lib/use-live-wallet.ts"), "utf8");

  it("single-flight lock blocks concurrent refreshes", () => {
    expect(live).toContain("refreshInflightRef.current = true");
    expect(live).toContain('return "busy"');
  });

  it("429 maps to a quiet up-to-date outcome, not an error banner", () => {
    expect(live).toContain("res.status === 429");
    expect(live).toContain('return "up-to-date"');
  });
});

describe("wallet overview wiring", () => {
  const overview = readFileSync(join(SRC, "app/(app)/wallet/wallet-overview.tsx"), "utf8");

  it("refresh icon is desktop-only (mobile uses pull-to-refresh)", () => {
    expect(overview).toContain("hidden md:flex items-center justify-center text-white/45");
  });

  it("pull gesture is disabled while any sheet is open", () => {
    expect(overview).toContain("isSendOpen ||");
    expect(overview).toContain("isNotificationsOpen");
    expect(overview).toContain("externalSheetOpen");
    expect(overview).toContain("disabled: anySheetOpen");
  });

  it("keeps probeMove attached after finishGesture and resets on visibilitychange", () => {
    const hook = readFileSync(join(SRC, "lib/use-pull-to-refresh.ts"), "utf8");
    const finishStart = hook.indexOf("const finishGesture = () => {");
    const finishEnd = hook.indexOf("const onVisibilityChange = () => {");
    expect(finishStart).toBeGreaterThan(-1);
    expect(finishEnd).toBeGreaterThan(finishStart);
    expect(hook.slice(finishStart, finishEnd)).not.toContain('removeEventListener("touchmove", probeMove)');
    expect(hook.slice(finishEnd)).toContain('removeEventListener("touchmove", probeMove)');
    expect(hook).toContain('document.addEventListener("visibilitychange", onVisibilityChange)');
    expect(hook).toContain('window.addEventListener("blur", resetGesture)');
  });
});
