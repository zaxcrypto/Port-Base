import { describe, expect, it } from "vitest";
import { isProxyableApiPath } from "./extension-proxy-allowlist";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(__dirname, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

describe("client request fan-out guards", () => {
  it("session.tsx write-throughs a verified /api/me answer into the useApi cache", () => {
    // Source-guard: SessionProvider is a client component tree with no unit harness; the guard pins
    // the contract that a successful session read seeds useApi("/api/me") consumers (wallet-overview,
    // use-self-profile) so they do not refetch it on mount.
    const source = read(join("components", "session.tsx"));
    const parsedGate = source.indexOf("meResponse.safeParse(data)");
    expect(parsedGate, "session read must validate /api/me data before trusting it").toBeGreaterThan(-1);
    const writeThrough = source.indexOf('writeApiCache("/api/me"', parsedGate);
    expect(writeThrough, "parsed /api/me data must be written into the useApi cache").toBeGreaterThan(-1);
    expect(source.slice(Math.max(0, parsedGate - 200), parsedGate)).toContain("status === 200");
  });

  it("use-live-wallet throttles subscriber onVisible reloads per hook instance and resets on epoch", () => {
    // Source-guard: the throttle is a per-hook-instance ref checked against a module epoch; a hook
    // render harness cannot reach the module-level subscriber fan-out, so pin the mechanism in source.
    const source = read("lib/use-live-wallet.ts");
    expect(source).toContain("VISIBLE_RELOAD_MIN_GAP_MS");
    expect(source).toContain("lastVisibleReloadRef");
    expect(source).toContain("last.epoch === visibleReloadEpoch");
    expect(source).toContain("now - last.at < VISIBLE_RELOAD_MIN_GAP_MS");
    // Network-mode switches and full state resets bump the epoch so a throttled hook reloads once.
    const modeBlock = source.slice(source.indexOf("subscribeNetworkMode(() => {"));
    expect(modeBlock).toContain("visibleReloadEpoch += 1");
    const resetBlock = source.slice(source.indexOf("export function resetLiveWalletState"));
    expect(resetBlock).toContain("visibleReloadEpoch += 1");
    // The App Lock gate short-circuits the reload before any throttle bookkeeping.
    const onVisible = source.slice(source.indexOf("onVisible: () => {"), source.indexOf("reloadAll();"));
    expect(onVisible.indexOf("appLockBlocksLiveReads()")).toBeLessThan(onVisible.indexOf("VISIBLE_RELOAD_MIN_GAP_MS"));
  });

  it("extension-bridge writes the worker's network mode only on a real switch", () => {
    // Source-guard: every fazer/bootstrap-state push reaches handleBridgeMessage; without the
    // same-mode check, writeNetworkMode's unconditional emit() re-fanned a wallet reload + SSE
    // reconnect per worker state push (the panel's 1-2s repeat reads).
    const source = read("lib/extension-bridge.ts");
    const handler = source.slice(source.indexOf("currentBootstrapState = incoming"));
    expect(handler).toContain("incoming.networkMode !== readNetworkMode()");
    expect(handler.indexOf("incoming.networkMode !== readNetworkMode()")).toBeLessThan(
      handler.indexOf("writeNetworkMode(incoming.networkMode,"),
    );
    // Applied pushes are remote writes: they never echo back to the worker as a fresh intent.
    expect(handler).toContain("writeNetworkMode(incoming.networkMode, { remote: true })");
  });

  it("use-live-wallet stops retrying the wallet SSE in an extension frame only after it failed without ever opening", () => {
    // Source-guard: EventSource cannot ride the worker proxy; where cookies are blocked it can only 401, so
    // the first never-opened failure disables it for the frame (the REST fallback poll takes over) while a
    // frame whose cookies reach the stream keeps its live connection.
    const source = read("lib/use-live-wallet.ts");
    const open = source.slice(source.indexOf("function openSharedStream()"), source.indexOf("new EventSource"));
    expect(open).toContain("frameStreamUnavailable && isExtensionFrameContext()");
    const afterOpen = source.slice(source.indexOf("new EventSource"), source.indexOf("source.addEventListener(\"balance\""));
    expect(afterOpen).toContain("everOpened = true");
    expect(afterOpen).toContain("!everOpened && isExtensionFrameContext()");
    expect(afterOpen).toContain("frameStreamUnavailable = true");
  });

  it("use-live-wallet cools burst-triggered reads for 30s after a failure inside extension frames", () => {
    // Source-guard: no hook render harness reaches the module-level subscriber fan-out; pin the
    // cooldown mechanism and its reset points.
    const source = read("lib/use-live-wallet.ts");
    expect(source).toContain("FRAME_READ_FAILURE_COOLDOWN_MS = 30_000");
    expect(source).toContain("noteFrameReadFailure");
    expect(source).toContain("frameReadCoolingDown()");
    // The cooldown records failures from both the wallet remote and the unread-count read, gates
    // the burst path, and clears on context switches (epoch bump, reset, unlock, online).
    const onVisible = source.slice(source.indexOf("onVisible: () => {"), source.indexOf("reloadAll();"));
    expect(onVisible).toContain("frameReadCoolingDown()");
    const failedEffect = source.slice(
      source.indexOf('remote.status !== "failed"'),
      source.indexOf("scheduleWalletAutoRetry(() => reload()"),
    );
    expect(failedEffect).toContain("noteFrameReadFailure()");
    const modeBlock = source.slice(source.indexOf("subscribeNetworkMode(() => {"));
    expect(modeBlock).toContain("frameReadBlockedUntil = 0");
    const resetBlock = source.slice(source.indexOf("export function resetLiveWalletState"));
    expect(resetBlock).toContain("frameReadBlockedUntil = 0");
  });
});

describe("tokenized-stocks fan-out guards", () => {
  const hookSource = () => read(join("lib", "use-tokenized-stocks.ts"));

  it("share one in-flight read with a short TTL, invalidate on change, and skip while App Lock blocks", () => {
    // Several surfaces (wallet-overview, send-wizard, swap-view, chat-pay-wizard) mount this hook
    // together; before the shared fetch each fired its own GET at the same millisecond.
    const source = hookSource();
    expect(source).toContain('dedupedJsonMeta<TokenizedStocksResponse>(url');
    expect(source).toContain("ttlMs: STOCKS_SHARED_TTL_MS");
    expect(source).toContain("invalidateSharedFetch(STOCKS_URL");
    // Locked sessions get 423s; the hook stays quiet until the unlock event resumes it.
    expect(source).toContain("if (appLockBlocksLiveReads()) return");
    expect(source).toContain("window.addEventListener(APP_LOCK_EVENT, onAppLockEvent)");
  });

  it("extension proxying and coalescing cover /api/tokenized-stocks", () => {
    const source = read(join("lib", "extension-proxy-allowlist.ts"));
    expect(source).toContain('"/api/tokenized-stocks",');
    expect(isProxyableApiPath("/api/tokenized-stocks", "GET")).toBe(true);
  });
});

describe("vault read fan-out guards", () => {
  const vaultSource = () => read(join("features", "vaults", "vault-context.tsx"));

  it("automatic vault reads are gated on auth, network mode, path, and the refusal cooldown", () => {
    // Source-guard: no render harness exists for the provider; pin the gate chain in source. The
    // global provider used to fire /api/vaults/markets + /api/vaults/state on every mount of every
    // signed-out or demo document (the HeadlessChrome /demo 401 loop).
    const source = vaultSource();
    expect(source).toContain("canAutoReadVaults({ isMainnet, userId: activeUserId, pathname, appLockBlocked, onVaultsRoute })");
    // Auto reads only fire while the user is on /vaults; off-route surfaces load on demand.
    expect(source).toContain('pathname?.startsWith("/vaults")');
    const request = source.slice(source.indexOf("const requestVaultData"), source.indexOf("const autoRead"));
    expect(request).toContain("vaultReadGate.blocked()");
    expect(request).toContain("appLockBlocked");
    expect(request).toContain("isLandingDemoPath(pathname)");
    expect(request).toContain("void refreshMarkets()");
    expect(request).toContain("void refreshLiveState()");
    // The off-route DeFi positions list calls the one-shot loader when it mounts (it only
    // mounts when its tab/section is visible), and so does VaultsView for the VaultsDrawer.
    const positions = read(join("components", "defi-position-list.tsx"));
    expect(positions).toContain("requestVaultData");
    const view = read(join("features", "vaults", "vaults-view.tsx"));
    expect(view).toContain("requestVaultData");
    // While the shared client App Lock state says blocked the provider must not auto-read at all;
    // unlocking flips it back and the effect runs the reads once.
    expect(source).toContain("isSharedAppLockBlocked(readSharedAppLockState()");
    expect(source).toContain("setAppLockBlocked(isSharedAppLockBlocked(parsed, Date.now()))");
    const autoEffect = source.slice(source.indexOf("}, [autoRead,") - 400, source.indexOf("}, [autoRead,"));
    expect(autoEffect).toContain("!autoRead || vaultReadGate.blocked()");
    expect(autoEffect).toContain("void refreshMarkets()");
    expect(autoEffect).toContain("void refreshLiveState()");
  });

  it("both vault reads share dedupedJsonMeta and feed the refusal gate; retries bypass it manually", () => {
    const source = vaultSource();
    expect(source).toContain('dedupedJsonMeta<{ vaults?: Vault[]; borrowMarkets?: BorrowMarket[] }>("/api/vaults/markets")');
    expect(source).toContain('dedupedJsonMeta<VaultStateResponse>("/api/vaults/state")');
    expect(source).toContain("vaultReadGate.note(status)");
    const retry = source.slice(source.indexOf("const retryMarkets"), source.indexOf("const refreshLiveState"));
    expect(retry).toContain("vaultReadGate.reset()");
    expect(retry).toContain("refreshMarkets({ manual: true })");
    // The raw fetch calls that used to fire per mount are gone; the action POST stays through fetchWithMfaStepUp.
    expect(source).not.toContain('fetch("/api/vaults/markets"');
    expect(source).not.toContain('fetch("/api/vaults/state"');
  });

  it("providers.tsx still mounts VaultProvider, so the read gate is what protects demos and signed-out pages", () => {
    const providers = read(join("components", "providers.tsx"));
    expect(providers).toContain("VaultProvider");
    expect(providers.indexOf("VaultProvider")).toBeGreaterThan(-1);
    // It wraps above the session provider: the gate inside vault-context is the only thing between
    // a demo page and the vaults APIs.
    expect(providers.indexOf("<VaultProvider>")).toBeLessThan(providers.indexOf("<SessionProvider") + 1_000);
  });
});

describe("unlock fan-out guards", () => {
  it("balance SSE pushes dispatch a notification event only on a balance increase", () => {
    const source = read("lib/use-live-wallet.ts");
    expect(source).toContain("lastSseBalanceUsdc");
    expect(source).toContain("balanceIncreased");
    // The dispatch must be conditional on an increase, not on every SSE beat, and it must funnel
    // through the trailing-edge coalescer so clustered signals emit one event instead of a burst.
    const balanceBlock = source.slice(source.indexOf('addEventListener("balance"'));
    const dispatchIdx = balanceBlock.indexOf("dispatchNotificationEventCoalesced(");
    expect(dispatchIdx).toBeGreaterThan(-1);
    expect(balanceBlock.lastIndexOf("if (balanceIncreased", dispatchIdx)).toBeGreaterThan(-1);
    expect(source).toContain("NOTIFICATION_EVENT_COALESCE_MS");
  });

  it("isAppLockUnlockEdge fires only on a real locked -> unlocked transition", async () => {
    const { isAppLockUnlockEdge } = await import("@/lib/use-live-wallet");
    expect(isAppLockUnlockEdge(true, false)).toBe(true);
    // Repeated unblocked events, first sightings, and lock edges are not unlocks.
    expect(isAppLockUnlockEdge(false, false)).toBe(false);
    expect(isAppLockUnlockEdge(null, false)).toBe(false);
    expect(isAppLockUnlockEdge(null, true)).toBe(false);
    expect(isAppLockUnlockEdge(false, true)).toBe(false);
  });

  it("shouldRunUnlockCatchUp dedupes the post-unlock poll to one per 5s", async () => {
    const { shouldRunUnlockCatchUp, UNLOCK_CATCH_UP_MIN_GAP_MS } = await import("@/lib/use-live-wallet");
    expect(UNLOCK_CATCH_UP_MIN_GAP_MS).toBe(5_000);
    const t0 = 1_000_000;
    expect(shouldRunUnlockCatchUp(0, t0)).toBe(true);
    expect(shouldRunUnlockCatchUp(t0, t0 + 1_000)).toBe(false);
    expect(shouldRunUnlockCatchUp(t0, t0 + 5_000)).toBe(true);
  });

  it("applyAppLockStateTransition gates catch-up work on the unlock edge and poll dedupe", () => {
    const source = read("lib/use-live-wallet.ts");
    const block = source.slice(source.indexOf("function applyAppLockStateTransition"));
    expect(block).toContain("lastSharedLockBlocked = blocked");
    expect(block).toContain("if (!isAppLockUnlockEdge(wasBlocked, blocked)) return");
    expect(block).toContain("shouldRunUnlockCatchUp(lastUnlockCatchUpPollAt, now)");
  });

  it("push-notifications persists the synced endpoint per user and skips the POST within 12h", () => {
    const source = read("components/push-notifications.tsx");
    expect(source).toContain('scopedUserKey(userId, PUSH_SYNCED_ENDPOINT_SUFFIX)');
    expect(source).toContain("PUSH_SYNCED_ENDPOINT_TTL_MS = 12 * 60 * 60 * 1000");
    expect(source).toContain("syncedPushEndpoint ?? readSyncedPushEndpoint(userId)");
    expect(source).toContain("writeSyncedPushEndpoint(userId, endpoint)");
  });

  it("session collapses event-triggered revalidations to one /api/me per 5s", () => {
    const source = read("components/session.tsx");
    expect(source).toContain("SESSION_EVENT_REFRESH_MIN_GAP_MS");
    expect(source).toContain("now - lastEventRefreshAt < SESSION_EVENT_REFRESH_MIN_GAP_MS");
    // The storage sign-in/out path stays immediate (forced) so cross-tab logout is not delayed.
    expect(source).toContain("refreshNow(true)");
    const state = read("lib/session-state.ts");
    expect(state).toContain("SESSION_EVENT_REFRESH_MIN_GAP_MS = 5_000");
  });
});
