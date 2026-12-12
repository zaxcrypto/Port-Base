import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { focusedPayRecipient, isMinimalExtensionSurface } from "./focused-pay";
import * as platforms from "./platforms";

const read = (path: string) => readFileSync(join(__dirname, "..", path), "utf8");
const query = "modal=1&platform=x&to=jack";

describe("focused X payment boundary", () => {
  it("accepts only an unambiguous panel recipient, including omitted platform=x from extension panelUrl and github", () => {
    expect(focusedPayRecipient("/panel", new URLSearchParams(query))).toEqual({ platform: "x", handle: "jack" });
    expect(focusedPayRecipient("/panel", new URLSearchParams("to=BuildWithBeast&theme=light&modal=1&palette=cyan&hint=signed-in"))).toEqual({ platform: "x", handle: "BuildWithBeast" });
    expect(focusedPayRecipient("/panel", new URLSearchParams("modal=1&platform=github&to=octocat"))).toEqual({ platform: "github", handle: "octocat" });
    // Discord focused payments must bypass the App Lock gate exactly like X and GitHub: the wizard's
    // execution is already guarded by the mandatory intent-bound passkey/PIN step-up.
    expect(focusedPayRecipient("/panel", new URLSearchParams("modal=1&platform=discord&to=80351110224678912"))).toEqual({ platform: "discord", handle: "80351110224678912" });
    // Google (email) focused payments from the Gmail Pay button bypass the App Lock gate exactly like
    // the other platforms: execution is still guarded by the mandatory intent-bound step-up.
    expect(focusedPayRecipient("/panel", new URLSearchParams("modal=1&platform=google&to=yashar%40encode.club"))).toEqual({ platform: "google", handle: "yashar@encode.club" });
    // The bypass is universal, never a per-platform subset: every valid platform in PLATFORMS -
    // including ones no extension button exists for yet - gets the same lock-free embedded UX, so a
    // platform added tomorrow needs no change here. Telegram, which no per-platform code ever
    // whitelisted, proves the generality.
    expect(focusedPayRecipient("/panel", new URLSearchParams("modal=1&platform=telegram&to=803511102"))).toEqual({ platform: "telegram", handle: "803511102" });
    // Sunset platforms stay disabled even in the embedded wizard.
    expect(focusedPayRecipient("/panel", new URLSearchParams("modal=1&platform=farcaster&to=vbuterin"))).toBeNull();
    // An unknown platform string names nobody: read as X, the same name could be someone else's.
    expect(focusedPayRecipient("/panel", new URLSearchParams("modal=1&platform=instagram&to=jack"))).toBeNull();
    expect(readFileSync(join(__dirname, "../../../extension/src/messages.ts"), "utf8")).toContain('if (view.platform !== "x") url.searchParams.set("platform", view.platform)');

    for (const path of ["/wallet", "/activity", "/settings", "/send", "/panel/auth-complete"]) {
      expect(focusedPayRecipient(path, new URLSearchParams(query))).toBeNull();
    }
    for (const suffix of ["&surface=popup", "&surface=float", "&surface=sidepanel", "&view=wallet", "&to=alice", "&fazer=alice", "&handle=alice"]) {
      expect(focusedPayRecipient("/panel", new URLSearchParams(query + suffix))).toBeNull();
    }
    for (const invalid of ["modal=1", "platform=x&to=jack", "modal=1&platform=x&to=bad%20name", "modal=1&platform=discord&to=jack", "modal=1&platform=google&to=not-an-email"]) {
      expect(focusedPayRecipient("/panel", new URLSearchParams(invalid))).toBeNull();
    }
  });

  it("identifies minimal extension surfaces accurately without affecting web routes", () => {
    expect(isMinimalExtensionSurface("/panel", "?to=BuildWithBeast&modal=1")).toBe(true);
    expect(isMinimalExtensionSurface("/panel", "?surface=popup")).toBe(true);
    expect(isMinimalExtensionSurface("/panel", "?surface=float")).toBe(true);
    expect(isMinimalExtensionSurface("/verify/intent_123", "")).toBe(true);
    expect(isMinimalExtensionSurface("/call/mic-permission", "?callId=c1")).toBe(true);
    expect(isMinimalExtensionSurface("/panel", "")).toBe(false);
    expect(isMinimalExtensionSurface("/wallet", "")).toBe(false);
    expect(isMinimalExtensionSurface("/send", "")).toBe(false);
  });

  it("fails closed if X is unavailable in the wizard", () => {
    const disabled = vi.spyOn(platforms, "isPlatformTemporarilyDisabled").mockReturnValue(true);
    try {
      expect(focusedPayRecipient("/panel", new URLSearchParams(query))).toBeNull();
    } finally {
      disabled.mockRestore();
    }
  });

  it("keeps lookup and wallet hooks gated on session readiness without blocking initial Amount rendering", () => {
    const wizard = read("app/(app)/send/send-wizard.tsx");
    expect(wizard).toContain('initialSocialRecipient ? (networkMode === "mainnet" ? "social-asset" : "amount") : "mode"');
    expect(wizard).toContain("const sessionReady = session.status === \"signed-in\";");
    expect(wizard).toContain("enabled: !focusedPay || sessionReady,");
    expect(wizard).toContain("includeMultiChain: !focusedPay,");
    expect(wizard).toContain("const spendSettings = useSpendSettings({ enabled: !focusedPay })");
    expect(wizard).toContain("const twoFactor = useTwoFactorStatus(!focusedPay)");
    expect(read("app/(app)/send/send-form.tsx")).toContain("lookupRecipient: !focusedPay");
    expect(read("app/(app)/send/use-send.ts")).toContain('useXProfile(lookupRecipient ? checkedHandle : "", platform)');
    expect(wizard).toContain("deferUntilPaint: focusedPay,");
    expect(wizard).toContain("retryNonce: recipientRetryNonce,");
    expect(wizard).toContain("(focusedPay && recipientPending) || overLoadedBalance");
    expect(wizard).toContain("if (focusedPay && recipientPending) return");
    expect(wizard).toContain("`${PLATFORM_NAMES[selectedPlatform]} account not found`");
    expect(wizard).toContain("Recipient verification unavailable.");
    expect(wizard).toContain("<span>Retry</span>");
    expect(wizard).not.toContain("Reopen to retry.");
    expect(wizard).toContain('socialLookup.status !== "found"');
  });

  it("renders the server-resolved username for id-typed recipients and never routes payments by it", () => {
    const wizard = read("app/(app)/send/send-wizard.tsx");
    // The display label comes from the server-resolved profile, shown only while the lookup matches
    // the typed recipient, while snowflake-typed platforms never render the raw ID during resolution.
    expect(wizard).toContain("resolvedSocialHandle");
    expect(wizard).toContain('!isGoogle && isHandleChecked && socialLookup.status === "found" ? socialLookup.profile.handle : null');
    expect(wizard).toContain('isNumericIdPlatform && isHandleChecked && socialLookup.status === "loading"');
    // The review screen names the exact numeric Discord user ID the payment settles to, as its own row.
    expect(wizard).toContain("Discord ID");
    expect(wizard).toContain('selectedPlatform === "discord"');
    // Execution still posts the typed recipient, never the display label.
    expect(wizard).toContain("recipientHandleOrAddress: cleanTypedHandle");
    // The embedded verification view gets the resolved label as a display-only prop.
    expect(wizard).toContain('recipientDisplay={selectedMode === "social" && resolvedSocialHandle ? `@${resolvedSocialHandle}` : null}');
    const verifyView = read("app/verify/[intentId]/verify-intent-view.tsx");
    expect(verifyView).toContain("recipientDisplay");
    expect(verifyView).toContain("recipientLabel");
  });

  it("shows live balance once ready without hiding shortcuts and leaves other App Locks intact", () => {
    const session = read("components/session.tsx");
    // Focused pay is NOT exempt from the AppLockGate: while the lock is engaged the pay
    // overlay must show the unlock sheet, not a SendForm with a balance read it can never
    // make (every live read is gated -> a skeleton that never resolves).
    expect(session).not.toContain("focusedPayRecipient");
    expect(session).toContain('return pathname === "/panel"');
    expect(session).toContain('? <AppLockGate {...props} />');
    const wizard = read("app/(app)/send/send-wizard.tsx");
    expect(wizard).toContain('balanceSlot === "loading" ? (');
    expect(wizard).toContain('<Skeleton className="inline-block h-3.5 w-12 rounded-full align-middle" />');
    expect(wizard).not.toContain("Balance hidden");
    expect(wizard).not.toContain("showPercentages={!focusedPay}");
    expect(wizard).toContain('const isOverBalance = (focusedPay ? balanceReady : true) &&');
    expect(wizard).toContain('!(focusedPay && step === "amount" && !assetFirst)');
    expect(wizard).toContain('if (focusedPay || !username');
    expect(wizard).toContain('if (focusedPay) { onDone?.(); return; }');
    expect(wizard).toContain('if (onAnotherSite || focusedPay)');
    expect(wizard).toContain('fetch("/api/verify/intents"');
    expect(wizard).toContain('if (activeVerifyIntent && (inDrawer || onAnotherSite || focusedPay))');
    expect(wizard).toContain('key={activeVerifyIntent.intentId}');
  });

  it("matches branded geometry, supports optimistic focused boot, and delegates resolved-modal readiness to the mounted wizard", () => {
    const css = readFileSync(join(__dirname, "../../../extension/public/boot.css"), "utf8");
    for (const value of ["position: fixed", "inset: 0", "display: flex", "flex-direction: column", "align-items: center", "justify-content: center", "width: 64px", "height: 64px", "gap: 16px", "font-size: 26px", "line-height: 1"]) expect(css).toContain(value);
    const boot = read("components/fazer-boot.tsx");
    expect(boot).toContain('fixed inset-0');
    expect(boot).toContain('flexDirection: "column", alignItems: "center", justifyContent: "center"');
    expect(boot).toContain('size-16');
    expect(boot).toContain('gap-4');
    expect(boot).toContain('text-[26px]');
    expect(boot).toContain('leading-none');
    const panelApp = read("app/panel/panel-app.tsx");
    expect(panelApp).toContain('!(modal && bootState === "ready")');
    expect(panelApp).toContain('optimisticFocusedReady');
    expect(read("app/(app)/send/send-wizard.tsx")).toContain('useExtensionReady(reportReady)');
    expect(read("lib/use-extension-ready.ts").match(/requestAnimationFrame\(/g)).toHaveLength(1);
  });
});
