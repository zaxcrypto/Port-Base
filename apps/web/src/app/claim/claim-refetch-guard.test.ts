import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const flow = readFileSync(join(__dirname, "claim-flow.tsx"), "utf8");
const useApi = readFileSync(join(__dirname, "..", "..", "lib", "api", "use-api.ts"), "utf8");

/**
 * Regression pins for the production request-storm hardening: an anonymous visitor bouncing
 * between the sign-in and claim tabs was turning every tab switch into a fresh GET /api/claim
 * (a public, auth-latch-exempt endpoint), and every network-mode notification was refetching
 * all mounted useApi consumers whether or not the mode actually changed.
 */
describe("claim flow refetch storm guards", () => {
  it("routes focus/visibility session re-checks through one cooled-down helper", () => {
    expect(flow).toContain("function useFocusRefetch(active: boolean, reload: () => void, cooldownMs = 5_000)");
    // Both session re-check call sites use the helper instead of hand-rolled listeners.
    expect(flow).toContain("useFocusRefetch(hasSessionAccount, reloadClaimSession)");
    expect(flow).toContain("useFocusRefetch(hasSessionAccount, reloadSession)");
  });

  it("the focus helper fuses double-fired events and rapid tab bouncing behind a cooldown", () => {
    expect(flow).toContain("if (now - lastFiredAtRef.current < cooldownMs) return;");
    // The clock is armed at attach time because attaching implies data is fresh or in flight.
    expect(flow).toContain("lastFiredAtRef.current = Date.now();");
  });

  it("the panel sign-in wait poll backs off and stops instead of polling forever", () => {
    // Fast detection in the first minute, cheap afterwards, hard stop for abandoned sign-ins.
    expect(flow).toContain("Date.now() - startedAt < 60_000 ? 2_500 : 15_000");
    expect(flow).toContain("Date.now() - startedAt > 10 * 60_000");
    // No unconditional fixed-rate interval survives for this flow.
    expect(flow).not.toContain("window.setInterval(check, 2500)");
  });

  it("no hand-rolled focus+visibility pair remains outside the helper", () => {
    // The two original inline listener pairs were the storm source; exactly one remains,
    // inside useFocusRefetch itself.
    const registrations = flow.match(/window\.addEventListener\("focus", check\)/g) ?? [];
    expect(registrations.length).toBe(1);
  });
});

describe("useApi network-mode refetch guard", () => {
  it("ignores same-value mode notifications instead of refetching every consumer", () => {
    expect(useApi).toContain("useSyncExternalStore(subscribeNetworkMode, readNetworkMode, readNetworkMode)");
    expect(useApi).toContain("if (prevModeRef.current === mode) return;");
  });

  it("still refetches when the environment truly switches", () => {
    const guardIndex = useApi.indexOf("if (prevModeRef.current === mode) return;");
    expect(guardIndex).toBeGreaterThan(-1);
    const after = useApi.slice(guardIndex);
    expect(after).toContain("setVersion((v) => v + 1)");
  });
});
