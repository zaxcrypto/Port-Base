import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Structure guards for the infinite-skeleton fix: the bootstrap must be deduped,
 * bounded by a timeout, retried once on transient failure, and able to re-enter
 * after a stranded "loading", a navigation mid-bootstrap must never freeze
 * e2eeStatus again.
 */
describe("Chat bootstrap + inbox reliability structure", () => {
  const src = readFileSync(resolve(__dirname, "chat-context.tsx"), "utf8");
  const session = readFileSync(resolve(__dirname, "../../components/session.tsx"), "utf8");
  const pageView = readFileSync(resolve(__dirname, "chat-page-view.tsx"), "utf8");
  const inboxList = readFileSync(resolve(__dirname, "components/chat-inbox-list.tsx"), "utf8");

  const ensure = src.slice(
    src.indexOf("const ensureE2eeBootstrap"),
    src.indexOf("// Fire the bootstrap when a chat surface"),
  );

  it("dedupes the bootstrap through a single in-flight run, a nav can never strand it", () => {
    expect(ensure).toContain("return e2eeInitRef.current");
    expect(ensure).toContain("e2eeInitRef.current = null");
    // The stranded state re-enters: "loading" is retryable when no init is in flight.
    expect(ensure).toContain('curStatus === "loading"');
    // No per-run `cancelled` flag inside the bootstrap, that was the freeze mechanism.
    expect(ensure).not.toContain("cancelled");
  });

  it("bounds the keys fetch with the chat timeout and retries transient failure once", () => {
    expect(ensure).toContain("timeoutMs: MESSAGE_LOAD_TIMEOUT_MS");
    expect(ensure).toContain("status === 0 || status >= 500");
    expect(ensure).toContain("await sleep(600)");
  });

  it("clears a mismatched-account seed before it can be shown", () => {
    expect(ensure).toContain("readChatCacheUserId()");
    expect(ensure).toContain("clearChatCaches()");
    expect(ensure).toContain("writeChatCacheUserId(keyData.userId)");
  });

  it("seeds the inbox from cache before first paint", () => {
    expect(src).toContain("useLayoutEffect(() => {");
    expect(src).toContain("readInboxCache(cachedUid)");
    expect(src).toContain("cached.map(inboxRowToConversation)");
  });

  it("persists the refreshed inbox back to the per-user cache", () => {
    const refreshOnce = src.slice(
      src.indexOf("const refreshConversationsOnce"),
      src.indexOf("const refreshConversations ="),
    );
    expect(refreshOnce).toContain("writeChatCacheUserId(uid)");
    expect(refreshOnce).toContain("writeInboxCache(uid, hydrated)");
    // One quick retry on network/5xx/timeout before the error flag.
    expect(refreshOnce).toContain("res.status >= 500");
    expect(refreshOnce).toContain("await sleep(600)");
  });

  it("retries a not-yet-hydrated session a bounded number of times", () => {
    const unauth = src.slice(
      src.indexOf('e2eeStatus !== "unauthenticated"'),
      src.indexOf("// Refire the moment the session resolves"),
    );
    expect(unauth).toContain("attempts < 24");
    expect(unauth).toContain("await sleep(2_500)");
  });

  it("refires on session-ready, focus and visibility, and resyncs on open", () => {
    expect(src).toContain('addEventListener("fazer:session-signed-in"');
    expect(src).toContain('addEventListener("focus"');
    expect(src).toContain('addEventListener("visibilitychange"');
    expect(src).toContain("if (!isOpen) return;");
    expect(src).toContain("void refreshConversations()");
  });

  it("bootstraps lazily when chat opens in a minimal extension window, the popup skeleton fix", () => {
    // Minimal surfaces skip the mount-time bootstrap so pure payment popups boot fast, but
    // opening chat there MUST fire it lazily: otherwise no uid ever resolves, every thread
    // load silent-bails, and the message list skeletons forever (the popup/panel bug).
    const openEffectIdx = src.indexOf("if (!isOpen) return;");
    expect(openEffectIdx).toBeGreaterThan(-1);
    const block = src.slice(openEffectIdx, openEffectIdx + 500);
    expect(block).toContain("isMinimalExtensionWindow()");
    expect(block).toContain("void ensureE2eeBootstrap()");
    // mount-time bootstrap still skips minimal windows, the payment-boot optimization stands
    const mountEffectIdx = src.indexOf("Fire the bootstrap when a chat surface is open");
    expect(mountEffectIdx).toBeGreaterThan(-1);
    expect(src.slice(mountEffectIdx, mountEffectIdx + 400)).toContain("if (isMinimalExtensionWindow()) return;");
    // locked sessions hydrate the inbox too, or a first-use popup shows an empty inbox forever
    const needsUnlockIdx = src.indexOf('setE2eeStatus("needs_unlock");');
    expect(needsUnlockIdx).toBeGreaterThan(-1);
    expect(src.slice(needsUnlockIdx, needsUnlockIdx + 600)).toContain("void refreshConversations().catch(() => {});");
  });

  it("never awaits decrypting work inside the bootstrap, the circular-await deadlock", () => {
    // The ready path must fire-and-forget inbox hydration: decryption checkpoints on the
    // bootstrap promise, so awaiting the refresh here cycles bootstrap -> refresh ->
    // decrypt -> bootstrap and never settles, pinning every thread on skeletons forever.
    expect(ensure).not.toContain("await Promise.all([refreshSettingsAndBlocks(), refreshConversations()])");
    expect(ensure).not.toContain("await refreshConversations()");
    expect(ensure).toContain("void refreshConversations().catch(() => {})");
  });

  it("recovers transient bootstrap failures with backoff retries that never stop in an open chat", () => {
    expect(src).toContain("scheduleE2eeRetry");
    expect(src).toContain("e2eeRetryCountRef");
    expect(src).toContain("Math.min(30_000, 1_000 * 2 ** (attempt - 1))");
    // The strict gate renders nothing until the bootstrap resolves, so a hard attempt cap
    // strands mobile users on the skeleton forever once a bad network moment outlasts it.
    expect(src).not.toContain("if (attempt > 4) return");
    // Retries belong to the open surface alone: leaving chat stops them, re-entering re-arms.
    expect(src).toContain("isChatSurfaceOpenRef.current");
  });

  it("drops a wedged bootstrap run past the watchdog so retries can never rejoin a dead promise", () => {
    // Mobile WebViews can strand IndexedDB or crypto promises with no settlement at all; without
    // the watchdog every retry would rejoin the same dead run and the surface would never recover.
    expect(src).toContain("e2eeInitStartedAtRef");
    expect(src).toContain("if (Date.now() - e2eeInitStartedAtRef.current < 45_000) return e2eeInitRef.current;");
    expect(src).toContain("e2eeInitRef.current = null;");
  });

  it("boots E2EE when ChatPageView mounts inside a drawer on non-/chat routes like /wallet", () => {
    // ChatDrawer opens from Quick Start (/wallet) and MobileMoreDrawer without navigating to /chat.
    // Without registering the mounted surface, isChatSurfaceOpen stayed false and the strict PIN
    // gate stranded the drawer on the neutral skeleton forever.
    expect(src).toContain("mountedSurfaceCount > 0");
    expect(src).toContain("registerChatSurface");
    expect(pageView).toContain("useEffect(() => registerChatSurface(), [registerChatSurface])");
  });

  it("bounds the decryption checkpoint and the first-page pipeline so dedupe slots always free", () => {
    expect(src).toContain("withTimeout(");
    expect(src).toContain('MESSAGE_PIPELINE_TIMEOUT_MS');
    expect(src).toContain('"E2EE bootstrap wait timed out"');
    expect(src).toContain('"Message pipeline timed out"');
  });

  it("revalidates threads that loaded undecryptable placeholders once keys unlock", () => {
    const unlock = src.slice(src.indexOf("const unlockE2eePin"), src.indexOf("const changeE2eePin"));
    const revalidate = src.slice(src.indexOf("const revalidateUnlockedMessages"), src.indexOf("/** Infinite scroll up"));
    expect(unlock).toContain("await revalidateUnlockedMessages()");
    expect(revalidate).toContain("messagesLoaded: false");
    expect(revalidate).toContain("decryptError");
  });

  it("skeleton gates strictly on an empty inbox, cached rows paint during any load", () => {
    // The unlocked tree only exists once the bootstrap resolved ready, so the page-level
    // skeleton condition keys off the conversation load alone - a bootstrap-phase loading
    // comparison here would mean chat content mounted before the strict gate resolved.
    expect(pageView).toContain(
      "isLoadingConversations && conversations.length === 0",
    );
    expect(pageView).not.toContain('(e2eeStatus === "loading" || isLoadingConversations)');
    expect(inboxList).toContain("isLoadingConversations && conversations.length === 0");
  });

  it("a failed refresh with rows shows a non-blocking retry strip, not shimmer", () => {
    for (const view of [pageView, inboxList]) {
      expect(view).toContain("conversationsLoadError && conversations.length > 0");
      expect(view).toContain("refresh chats");
    }
  });

  it("sign-out clears cached inbox rows and the session broadcasts readiness", () => {
    expect(session).toContain('dispatchEvent(new CustomEvent("fazer:session-signed-in"))');
    expect(session).toContain("clearChatCaches()");
  });
});
