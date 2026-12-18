import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const appNavSrc = readFileSync(join(__dirname, "..", "components", "app-nav.tsx"), "utf8");
const chatContextSrc = readFileSync(join(__dirname, "..", "features", "chat", "chat-context.tsx"), "utf8");
const selfProfileSrc = readFileSync(join(__dirname, "..", "features", "profile", "use-self-profile.ts"), "utf8");
const appLockGateSrc = readFileSync(join(__dirname, "..", "components", "app-lock-gate.tsx"), "utf8");
const walletsSrc = readFileSync(join(__dirname, "wallets.ts"), "utf8");
const walletOverviewSrc = readFileSync(join(__dirname, "..", "app", "(app)", "wallet", "wallet-overview.tsx"), "utf8");

/**
 * Pins the cold-open request discipline: entering Fazer fetches only what the active screen
 * needs. Route prefetching is intent-only, chat networking waits for a chat surface, account
 * lookups wait for the profile UI, and server locks / wallet validations are coalesced.
 */
describe("cold-open request discipline", () => {
  it("the nav shell never idle-prefetches every sibling route on mount", () => {
    expect(appNavSrc).not.toContain("router.prefetch(item.href)");
    expect(appNavSrc).not.toContain("prefetch={true}");
  });

  it("nav links prefetch only on real user intent (hover, touch, focus)", () => {
    expect(appNavSrc).toContain("export function IntentPrefetchLink");
    expect(appNavSrc).toContain("prefetch={intent ? true : false}");
    expect(appNavSrc).toContain("onTouchStart");
    expect(appNavSrc).toContain("<IntentPrefetchLink");
  });

  it("chat networking is gated on an open chat surface, not app boot", () => {
    expect(chatContextSrc).toContain('const isChatSurfaceOpen = Boolean(pathname?.startsWith("/chat") || isOpen || mountedSurfaceCount > 0);');
    const mountBootstrap = chatContextSrc.slice(chatContextSrc.indexOf("Fire the bootstrap when a chat surface"));
    expect(mountBootstrap.slice(0, 400)).toContain("if (!isChatSurfaceOpen) return;");
  });

  it("the session/focus kick never fires chat fetches outside chat surfaces", () => {
    const kick = chatContextSrc.slice(chatContextSrc.indexOf('window.addEventListener("fazer:session-signed-in", onSignedIn)'));
    const effectStart = chatContextSrc.lastIndexOf("useEffect(() => {", chatContextSrc.indexOf('window.addEventListener("fazer:session-signed-in", onSignedIn)'));
    const effectHead = chatContextSrc.slice(effectStart, effectStart + 200);
    expect(effectHead).toContain("if (!isChatSurfaceOpen) return;");
    expect(kick.length).toBeGreaterThan(0);
  });

  it("account lookups only fire when the profile UI is opened", () => {
    expect(selfProfileSrc).toContain('useApi("/api/accounts", linkedAccountsResponse, { ttlMs: Infinity, enabled: fetchEnabled })');
    expect(selfProfileSrc).not.toContain('useApi("/api/accounts/');
    expect(selfProfileSrc).toContain('useApi("/api/me", meResponse, { ttlMs: Infinity, enabled: fetchEnabled })');
    expect(walletOverviewSrc).toContain("useSelfProfileData(isProfileOpen)");
  });

  it("server-lock POSTs are coalesced and the stamp resets on unlock", () => {
    expect(appLockGateSrc).toContain("function issueServerLock(): Promise<unknown> | null");
    expect(appLockGateSrc).toContain("if (now - lastServerLockIssuedAt < 2_000) return null;");
    expect(appLockGateSrc).toContain("lastServerLockIssuedAt = 0;");
    // No raw undeduped lock POSTs remain outside the helper and the pagehide beacon path.
    const directPosts = appLockGateSrc.match(/void extensionFetch\("\/api\/security\/app-lock\/lock", \{ method: "POST", credentials: "include", cache: "no-store" \}\)/g);
    expect(directPosts).toBeNull();
  });

  it("a failed upstream wallet validation is negatively cached per user and mode", () => {
    expect(walletsSrc).toContain("WALLET_VALIDATION_FAILURE_CACHE_MS");
    expect(walletsSrc).toContain("walletValidationFailures.set(validationFailureKey, { at: Date.now(), notAccessible })");
    expect(walletsSrc).toContain("walletValidationFailures.delete(validationFailureKey)");
    expect(walletsSrc).toContain("!validationRecentlyFailed");
  });
});
