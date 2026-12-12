import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "..", "..");
const read = (path: string) => readFileSync(join(SRC, path), "utf8");

describe("first-load skeletons - no false empty flash", () => {
  const flow = read("app/claim/claim-flow.tsx");
  const drawer = read("components/claim-drawer.tsx");

  it("ClaimInbox shows a skeleton while the linked fetch is in flight, never the unlinked copy", () => {
    const skeletonIdx = flow.indexOf('linkedRemote.status === "loading"');
    const failedIdx = flow.indexOf('linkedRemote.status === "failed"');
    const emptyIdx = flow.indexOf("No social accounts linked yet");
    // Skeleton first, error affordance second, empty copy only inside the ready branch.
    expect(skeletonIdx).toBeGreaterThan(-1);
    expect(failedIdx).toBeGreaterThan(skeletonIdx);
    expect(emptyIdx).toBeGreaterThan(failedIdx);
    expect(flow).toContain('aria-busy="true"');
  });

  it("both summary banners gate on loading and failed before any 'waiting' counts", () => {
    const occurrences = drawer.split('if (remote.status === "loading") return <ClaimBannerSkeleton />');
    // Testnet + Mainnet banners both early-return.
    expect(occurrences.length - 1).toBe(2);
    expect(drawer.split('remote.status === "failed"').length - 1).toBeGreaterThanOrEqual(2);
    // "Nothing waiting" is reachable only after the ready gate in the mainnet banner.
    expect(drawer.indexOf("Nothing waiting")).toBeGreaterThan(drawer.indexOf('if (remote.status === "failed")'));
  });

  it("useApi keeps last good data on reload (no skeleton flash on revalidate)", () => {
    const api = read("lib/api/use-api.ts");
    expect(api).toContain('remote.status === "ready" ? { ...remote, refreshing: true } : { status: "loading" }');
    // A failed reload preserves the ready data instead of swapping in the error.
    expect(api).toContain('{ ...s.remote, refreshing: false }');
  });
});

describe("immediate claim feedback", () => {
  const flow = read("app/claim/claim-flow.tsx");
  const drawer = read("components/claim-drawer.tsx");
  const dest = read("app/claim/claim-destination.tsx");
  const toast = read("components/dynamic-island-toast.tsx");

  it("toasts accept a stable id so an in-flight toast is updated in place", () => {
    expect(toast).toContain("id?: string");
    // A second add with the same id replaces the visible toast: the provider keeps a
    // single active item, so updates never stack duplicates.
    expect(toast).toContain("setToasts([{ id, type, title, description, duration }])");
    expect(toast).toContain("toastFn.loading");
  });

  it("linked claim uses a ref guard, per-payment busy set, aria-busy and a token-labelled updating toast", () => {
    expect(flow).toContain("claimingRef.current.has(paymentId)");
    expect(flow).toContain("claimingRef.current.add(paymentId)");
    expect(flow).toContain("claimingPaymentIds");
    // In-flight toast carries the real asset symbol, never a hardcoded USDC.
    expect(flow).toContain('const symbol = (payment.token ?? "USDC").toUpperCase()');
    expect(flow).toContain("toast.loading(`Claiming ${payment.receive} ${symbol}...`, { id: toastId })");
    expect(flow).toContain("{ id: toastId }");
    expect(flow).toContain("aria-busy={isClaiming || undefined}");
    expect(flow).toContain("animate-spin");
    // Other rows stay interactive: disabled is per payment id, never global.
    expect(flow).toContain("claimingPaymentIds.has(p.id)");
    expect(flow).not.toContain("claimingPaymentId !== null");
  });

  it("banner Claim All shows one aggregated updating toast and a ref guard", () => {
    expect(drawer).toContain("busyRef.current");
    expect(drawer).toContain('const toastId = "claim-all"');
    expect(drawer).toContain("toast.loading(`Claiming ${normalPayments.length} payments...`, { id: toastId })");
    // Both banners got the aggregated toast.
    expect(drawer.split('"claim-all"').length - 1).toBeGreaterThanOrEqual(2);
    expect(drawer).toContain("busyIdsRef.current.has(p.id)");
    expect(drawer).toContain("busyIds.has(p.id)");
    expect(drawer).toContain("aria-busy={busy || undefined}");
  });

  it("ClaimDestination guards double-submit, labels by real token and updates its toast", () => {
    expect(dest).toContain("busyRef.current");
    expect(dest).toContain("busyRef.current = true");
    expect(dest).toContain("toast.loading(`Claiming ${amount}...`, { id: toastId })");
    expect(dest).toContain('{ id: toastId }');
    expect(dest).toContain("aria-busy={busy || undefined}");
    // Amount labels follow the payment token - no hardcoded USDC suffix.
    expect(dest).toContain('(payment.token ?? "USDC").toUpperCase()');
    expect(dest).not.toContain("`${showUsdc(payment.receive)} USDC`");
  });
});

describe("palette consistency", () => {
  const themes = read("lib/lock-mascot-themes.ts");

  it("lock mascot themes include Base Blue - no cyan fallback under the default palette", () => {
    expect(themes).toContain('{ id: "base-blue"');
    const mascots = read("components/fazer-lock-mascot.tsx");
    // The orb renders the theme resolved from the active palette, so the table entry is
    // what stops a cyan sphere appearing while Base Blue is selected.
    expect(mascots).toContain("mascotThemeIndexForPalette(activePalette)");
  });
});
