import assert from "node:assert/strict";
import { test } from "node:test";
import {
  asNetworkModeIntent,
  defaultUnifiedState,
  mergeUnifiedState,
  networkModeIntentWins,
  shouldAdoptRemoteNetworkMode,
  shouldForceSyncOnPatch,
  shouldReportLocalModeIntent,
  type FazerUnifiedState,
  type FazerUnifiedStatePatch,
  type SyncNetworkMode,
} from "./sync-store.ts";

/**
 * Deterministic simulation of the network-mode sync bus: a worker holding the global
 * FazerUnifiedState, a fake `/api/extension/sync` server (header mode wins, else the persisted
 * preference), a top-frame website tab (fazer-sync semantics), and a framed panel surface
 * (bootstrap + intent semantics). Each tick applies every queued event exactly once, so the
 * same scenario is byte-for-byte reproducible under the legacy and fixed rules.
 */

type Mode = SyncNetworkMode;

interface SimConfig {
  /** Legacy: every patch/read carrying a mode overwrites the global mode. */
  legacy: boolean;
  /** Whether the settings PUT persists the server preference (allowlisted proxy or cookies). */
  putSucceeds: boolean;
}

interface QueuedRead {
  surface: string;
  mode: Mode;
}

class Surface {
  local: Mode;
  transitions = 0;
  /** The last global mode this surface accepted or reported. */
  knownGlobal: Mode | null = null;
  /** Epoch of this surface's own newest user intent (0 = none). */
  lastLocalIntentAt = 0;
  /** Newest worker revision this surface adopted - reordered pushes older than it are dropped. */
  lastRevision = 0;
  writes = 0;

  readonly name: string;

  constructor(name: string, local: Mode) {
    this.name = name;
    this.local = local;
  }
}

class Sim {
  state: FazerUnifiedState;
  serverPref: Mode;
  surfaces: Surface[];
  queue: Array<() => void> = [];
  forcedSyncs = 0;
  serverReads = 0;
  now = 1;

  constructor(cfg: SimConfig, serverPref: Mode, surfaces: Surface[]) {
    this.cfg = cfg;
    this.serverPref = serverPref;
    this.surfaces = surfaces;
    this.state = mergeUnifiedState(defaultUnifiedState(), {
      auth: { authenticated: true, userId: "u1", checkedAt: 1 },
      networkMode: serverPref,
    });
  }
  private cfg: SimConfig;

  /** The server response mode: the request header wins, else the persisted preference. */
  serverMode(header: Mode | undefined): Mode {
    this.serverReads += 1;
    return header ?? this.serverPref;
  }

  /** Worker commit + broadcast fan-out, exactly like commitUnifiedPatch. */
  commit(patch: FazerUnifiedStatePatch): void {
    const prev = this.state;
    let next = mergeUnifiedState(prev, patch, this.now++);
    if (this.cfg.legacy && (patch.networkMode === "mainnet" || patch.networkMode === "testnet")) {
      // Legacy semantics: last writer wins, reads and lifecycle pushes included.
      next = { ...next, networkMode: patch.networkMode };
    }
    this.state = next;
    const modeEdge = next.networkMode !== prev.networkMode;
    if (modeEdge || shouldForceSyncOnPatch(prev, patch)) {
      this.forcedSyncs += 1;
      this.serverSync(next.networkMode);
    }
    for (const surface of this.surfaces) this.deliver(surface);
  }

  /** syncUnifiedFromServer: server response commits networkMode + wallets[resolved]. */
  serverSync(header: Mode | undefined): void {
    const resolved = this.serverMode(header);
    // The legacy worker committed the resolved mode; the fixed worker only adopts it pre-intent.
    const prev = this.state;
    let next = mergeUnifiedState(prev, { networkMode: resolved }, this.now++);
    if (this.cfg.legacy) next = { ...next, networkMode: resolved };
    this.state = next;
    for (const surface of this.surfaces) this.deliver(surface);
  }

  /** A proxied/invalidated wallet read for `mode`: the legacy worker adopted it as global mode. */
  walletRead(mode: Mode): void {
    this.serverReads += 1;
    if (this.cfg.legacy) {
      const prev = this.state;
      this.state = { ...mergeUnifiedState(prev, {}, this.now++), networkMode: mode };
      if (this.state.networkMode !== prev.networkMode) {
        for (const surface of this.surfaces) this.deliver(surface);
      }
    }
  }

  /** Website tab: revision-ordered adoption of remote state; legacy re-pushes divergence. */
  deliver(surface: Surface, state = this.state): void {
    const remote = state;
    if (!this.cfg.legacy && remote.revision < surface.lastRevision) return;
    surface.lastRevision = Math.max(surface.lastRevision, remote.revision);
    const adopt = this.cfg.legacy
      ? remote.updatedAt > 0
      : shouldAdoptRemoteNetworkMode(remote.networkModeUpdatedAt, remote.updatedAt, surface.lastLocalIntentAt);
    if (!adopt) return;
    if (surface.local !== remote.networkMode) {
      surface.local = remote.networkMode;
      surface.transitions += 1;
      if (this.cfg.legacy) {
        // The changed-mode reload fires a balance invalidate + a wallet read carrying this mode.
        this.queue.push(() => this.walletRead(remote.networkMode));
      }
    }
    if (this.cfg.legacy || surface.knownGlobal === null) surface.knownGlobal = remote.networkMode;
    else if (remote.networkMode === surface.local) surface.knownGlobal = remote.networkMode;
  }

  /** A fazer-sync lifecycle writeSync: legacy pushed the mode; fixed never moves the mode -
   *  only genuine user toggles carry intents, mirrored by explicitToggle/panelToggle. */
  writeSync(surface: Surface): void {
    if (this.cfg.legacy) {
      this.commit({ networkMode: surface.local });
      return;
    }
    if (surface.knownGlobal === null) surface.knownGlobal = surface.local;
  }

  /** A genuine user toggle in a top-frame web tab: local write + explicit intent to the worker. */
  explicitToggle(surface: Surface, mode: Mode): void {
    surface.local = mode;
    surface.transitions += 1;
    surface.lastLocalIntentAt = this.now;
    surface.knownGlobal = mode;
    this.commit({ networkModeIntent: { mode, at: this.now, source: surface.name } });
  }

  /** A server-preference hydration write (or any other remote-applied local write): changes the
   *  tab's local mode but carries no intent, so the worker never hears it. */
  silentLocalWrite(surface: Surface, mode: Mode): void {
    if (surface.local === mode) return;
    surface.local = mode;
    surface.transitions += 1;
  }

  /** A framed panel surface: user toggle -> local write + intent + (maybe failing) PUT. */
  panelToggle(surface: Surface, mode: Mode): void {
    surface.local = mode;
    surface.transitions += 1;
    if (!this.cfg.legacy) {
      surface.lastLocalIntentAt = this.now;
      this.commit({ networkModeIntent: { mode, at: this.now, source: surface.name } });
    } else {
      // The framed panel can only reach the worker through a balance invalidate, whose
      // wallet read carried the surface's mode straight into the global state.
      this.walletRead(mode);
    }
    if (this.cfg.putSucceeds) {
      this.serverPref = mode;
      return;
    }
    // Failed PUT: the settings row reverts the local toggle, which is itself a user-visible write.
    this.queue.push(() => {
      surface.local = this.serverPref;
      surface.transitions += 1;
      if (this.cfg.legacy) this.walletRead(surface.local);
      else {
        surface.lastLocalIntentAt = this.now;
        this.commit({ networkModeIntent: { mode: surface.local, at: this.now, source: surface.name } });
      }
    });
  }

  drain(maxTicks = 200): number {
    let ticks = 0;
    while (this.queue.length > 0 && ticks < maxTicks) {
      ticks += 1;
      const batch = this.queue;
      this.queue = [];
      for (const fn of batch) fn();
    }
    return ticks;
  }
}

test("legacy rules reproduce the reported oscillation", () => {
  const tab = new Surface("web-tab", "mainnet");
  const panel = new Surface("panel", "mainnet");
  const sim = new Sim({ legacy: true, putSucceeds: false }, "mainnet", [tab, panel]);

  sim.panelToggle(panel, "testnet");
  // Periodic header-less syncs + a tab that keeps re-asserting its own localStorage mode.
  for (let i = 0; i < 12; i += 1) {
    sim.serverSync(undefined);
    sim.writeSync(tab);
    sim.drain();
  }
  const transitions = tab.transitions + panel.transitions;
  // The bug: surfaces keep flipping as reads and stale preferences keep rewriting the global mode.
  assert.ok(transitions > 2, `legacy sim should oscillate, got ${transitions} transitions`);
});

test("panel toggle converges in <=2 transitions per surface when the PUT succeeds", () => {
  const tab = new Surface("web-tab", "mainnet");
  const panel = new Surface("panel", "mainnet");
  const sim = new Sim({ legacy: false, putSucceeds: true }, "mainnet", [tab, panel]);

  sim.panelToggle(panel, "testnet");
  for (let i = 0; i < 12; i += 1) {
    sim.serverSync(undefined);
    sim.writeSync(tab);
    sim.writeSync(panel);
    sim.drain();
  }
  assert.equal(sim.state.networkMode, "testnet");
  assert.equal(tab.local, "testnet");
  assert.equal(panel.local, "testnet");
  assert.ok(tab.transitions <= 1, `tab transitioned ${tab.transitions} times`);
  assert.ok(panel.transitions <= 2, `panel transitioned ${panel.transitions} times`);
  // After the intent lands, routine lifecycle pushes and header-less syncs force no extra reads.
  const syncsAfterConvergence = sim.forcedSyncs;
  sim.writeSync(tab);
  sim.serverSync(undefined);
  sim.drain();
  assert.equal(sim.forcedSyncs, syncsAfterConvergence);
});

test("failed PUT reverts exactly once and the revert propagates once", () => {
  const tab = new Surface("web-tab", "mainnet");
  const panel = new Surface("panel", "mainnet");
  const sim = new Sim({ legacy: false, putSucceeds: false }, "mainnet", [tab, panel]);

  sim.panelToggle(panel, "testnet");
  for (let i = 0; i < 12; i += 1) {
    sim.serverSync(undefined);
    sim.writeSync(tab);
    sim.drain();
  }
  assert.equal(sim.state.networkMode, "mainnet");
  assert.equal(tab.local, "mainnet");
  assert.equal(panel.local, "mainnet");
  // Toggle + revert = 2 panel transitions; the tab flips to testnet then back = 2.
  assert.ok(panel.transitions <= 2, `panel transitioned ${panel.transitions} times`);
  assert.ok(tab.transitions <= 2, `tab transitioned ${tab.transitions} times`);
});

test("a stale server adoption can never override a newer local toggle", () => {
  const tab = new Surface("web-tab", "mainnet");
  const sim = new Sim({ legacy: false, putSucceeds: true }, "mainnet", [tab]);

  // The user toggles testnet; the server preference is still mainnet.
  sim.panelToggle(tab, "testnet");
  sim.drain();
  // Header-less syncs keep returning the stale preference until the PUT lands: no flip.
  sim.serverSync(undefined);
  sim.serverSync(undefined);
  assert.equal(sim.state.networkMode, "testnet");
  assert.equal(tab.local, "testnet");
});

test("rapid back-and-forth toggles settle on the last intent", () => {
  const tab = new Surface("web-tab", "mainnet");
  const panel = new Surface("panel", "mainnet");
  const sim = new Sim({ legacy: false, putSucceeds: true }, "mainnet", [tab, panel]);

  sim.panelToggle(panel, "testnet");
  sim.panelToggle(panel, "mainnet");
  sim.panelToggle(panel, "testnet");
  for (let i = 0; i < 8; i += 1) {
    sim.serverSync(undefined);
    sim.writeSync(tab);
    sim.drain();
  }
  assert.equal(sim.state.networkMode, "testnet");
  assert.equal(tab.local, "testnet");
  assert.equal(panel.local, "testnet");
});

test("initial hydration adopts the server preference exactly once", () => {
  const tab = new Surface("web-tab", "mainnet");
  const sim = new Sim({ legacy: false, putSucceeds: true }, "testnet", [tab]);

  // Worker boots with no user intent: the first server sync adopts the persisted preference.
  sim.serverSync(undefined);
  assert.equal(sim.state.networkMode, "testnet");
  // Later header-less syncs keep agreeing - no repeated adoption churn.
  sim.serverSync(undefined);
  assert.equal(sim.state.networkMode, "testnet");
  assert.equal(tab.local, "testnet");
  assert.equal(tab.transitions, 1);
});

test("two tabs holding different local modes converge without oscillation", () => {
  const tabA = new Surface("tab-a", "mainnet");
  const tabB = new Surface("tab-b", "testnet");
  const sim = new Sim({ legacy: false, putSucceeds: true }, "mainnet", [tabA, tabB]);
  // Both tabs boot: they first see the worker state (server preference, pre-intent), adopt it,
  // and learn the global mode - a stale stored mode is overwritten, not asserted as intent.
  for (const surface of sim.surfaces) sim.deliver(surface);
  sim.writeSync(tabA);
  sim.writeSync(tabB);
  sim.drain();
  for (let i = 0; i < 8; i += 1) {
    sim.serverSync(undefined);
    sim.writeSync(tabA);
    sim.writeSync(tabB);
    sim.drain();
  }
  assert.equal(sim.state.networkMode, "mainnet");
  assert.equal(tabA.local, sim.state.networkMode);
  assert.equal(tabB.local, sim.state.networkMode);
});

test("mergeUnifiedState reducer: intent beats stale writes, plain mode only pre-intent", () => {
  let state = mergeUnifiedState(defaultUnifiedState(), {
    auth: { authenticated: true },
    networkMode: "mainnet",
  });
  // A user intent moves the mode and stamps it.
  state = mergeUnifiedState(state, {
    networkModeIntent: { mode: "testnet", at: 100, source: "panel" },
  });
  assert.equal(state.networkMode, "testnet");
  assert.equal(state.networkModeUpdatedAt, 100);
  assert.equal(state.networkModeSource, "panel");
  // A plain lifecycle mode push is ignored once intent exists.
  state = mergeUnifiedState(state, { networkMode: "mainnet" });
  assert.equal(state.networkMode, "testnet");
  // An older intent is ignored; a newer one wins.
  state = mergeUnifiedState(state, {
    networkModeIntent: { mode: "mainnet", at: 50, source: "web-tab" },
  });
  assert.equal(state.networkMode, "testnet");
  state = mergeUnifiedState(state, {
    networkModeIntent: { mode: "mainnet", at: 150, source: "web-tab" },
  });
  assert.equal(state.networkMode, "mainnet");
  assert.equal(state.networkModeUpdatedAt, 150);
});

test("asUnifiedState round-trips the new mode stamp fields", async () => {
  const { asUnifiedState } = await import("./sync-store.ts");
  const state = mergeUnifiedState(defaultUnifiedState(), {
    auth: { authenticated: true },
    networkModeIntent: { mode: "testnet", at: 42, source: "web-tab" },
  });
  const parsed = asUnifiedState(JSON.parse(JSON.stringify(state)));
  assert.equal(parsed.networkMode, "testnet");
  assert.equal(parsed.networkModeUpdatedAt, 42);
  assert.equal(parsed.networkModeSource, "web-tab");
  // Stored state from older versions lacks the fields and still parses.
  const legacy = asUnifiedState({ networkMode: "testnet", auth: { authenticated: true } });
  assert.equal(legacy.networkMode, "testnet");
  assert.equal(legacy.networkModeUpdatedAt, 0);
  assert.equal(legacy.networkModeSource, "");
});

test("intent ordering helpers", () => {
  assert.equal(asNetworkModeIntent({ mode: "testnet", at: 5, source: "x" })?.mode, "testnet");
  assert.equal(asNetworkModeIntent({ mode: "bogus", at: 5, source: "x" }), null);
  assert.equal(asNetworkModeIntent({ mode: "testnet", at: -1, source: "x" }), null);
  assert.equal(networkModeIntentWins({ at: 10, source: "a" }, 9, "z"), true);
  assert.equal(networkModeIntentWins({ at: 9, source: "z" }, 10, "a"), false);
  assert.equal(networkModeIntentWins({ at: 10, source: "b" }, 10, "a"), true);
  assert.equal(shouldAdoptRemoteNetworkMode(0, 5, 0), true);
  assert.equal(shouldAdoptRemoteNetworkMode(50, 5, 100), false);
  assert.equal(shouldAdoptRemoteNetworkMode(150, 5, 100), true);
  assert.equal(shouldReportLocalModeIntent("testnet", "mainnet"), true);
  assert.equal(shouldReportLocalModeIntent("testnet", "testnet"), false);
  assert.equal(shouldReportLocalModeIntent("testnet", null), false);
});

test("a reordered stale worker push can never revert a tab or echo as intent", () => {
  const tab = new Surface("web-tab", "mainnet");
  const sim = new Sim({ legacy: false, putSucceeds: true }, "mainnet", [tab]);

  // The user toggles testnet: worker accepts, revision N+1 carries testnet.
  sim.explicitToggle(tab, "testnet");
  sim.drain();
  assert.equal(sim.state.networkMode, "testnet");
  assert.equal(tab.local, "testnet");
  const before = tab.transitions;

  // Now the OLD pre-intent snapshot arrives late (storage event vs broadcast reorder): a state
  // with a lower revision but the old mainnet mode. The tab must drop it entirely.
  const staleSnapshot = { ...sim.state, revision: 0, networkMode: "mainnet" as Mode, networkModeUpdatedAt: 0 };
  sim.deliver(tab, staleSnapshot);
  sim.writeSync(tab);
  sim.drain();
  assert.equal(tab.local, "testnet");
  assert.equal(sim.state.networkMode, "testnet");
  assert.equal(tab.transitions, before, "stale push caused a visible flip");
});

test("a hydration write never becomes a worker intent (the oscillation soldier)", () => {
  const tabA = new Surface("tab-a", "mainnet");
  const tabB = new Surface("tab-b", "mainnet");
  const sim = new Sim({ legacy: false, putSucceeds: true }, "mainnet", [tabA, tabB]);

  // User toggles testnet in tab-a; the PUT is still in flight so the server preference lags.
  sim.serverPref = "mainnet";
  sim.explicitToggle(tabA, "testnet");
  sim.drain();
  assert.equal(sim.state.networkMode, "testnet");

  // Tab-b boots mid-flight: hydration applies the stale server preference locally - but because
  // remote writes carry no intent, the worker never hears it and the next push heals the tab.
  sim.silentLocalWrite(tabB, sim.serverPref);
  sim.writeSync(tabB);
  sim.drain();
  assert.equal(sim.state.networkMode, "testnet", "hydration write reached the worker");
  for (const surface of sim.surfaces) sim.deliver(surface);
  sim.drain();
  assert.equal(tabB.local, "testnet");
  // The worker's immunity is the invariant; the one tab that took the stale write heals with at
  // most the adopt + write + heal flips, and in practice the web hydration skip prevents even
  // that. Every other surface never moves at all.
  assert.ok(tabB.transitions <= 3, `tab-b flipped ${tabB.transitions} times`);
  assert.equal(tabA.local, "testnet");
  assert.equal(tabA.transitions, 1, "the toggling tab must never flip again");
});

test("broadcast propagation in background tabs raises no competing intents", () => {
  const tabA = new Surface("tab-a", "mainnet");
  const tabB = new Surface("tab-b", "mainnet");
  const tabC = new Surface("tab-c", "mainnet");
  const sim = new Sim({ legacy: false, putSucceeds: true }, "mainnet", [tabA, tabB, tabC]);

  sim.explicitToggle(tabA, "testnet");
  // The BroadcastChannel propagation lands in the other tabs before the worker push does:
  // those writes are remote-applied propagations, so writeSync after them must stay silent.
  sim.silentLocalWrite(tabB, "testnet");
  sim.silentLocalWrite(tabC, "testnet");
  sim.writeSync(tabB);
  sim.writeSync(tabC);
  sim.drain();
  for (let i = 0; i < 6; i += 1) {
    sim.serverSync(undefined);
    sim.writeSync(tabA);
    sim.writeSync(tabB);
    sim.writeSync(tabC);
    sim.drain();
  }
  assert.equal(sim.state.networkMode, "testnet");
  for (const surface of [tabA, tabB, tabC]) {
    assert.equal(surface.local, "testnet");
    assert.ok(surface.transitions <= 1, `${surface.name} flipped ${surface.transitions} times`);
  }
});

test("explicit web-tab toggles propagate to every surface exactly once", () => {
  const tabA = new Surface("tab-a", "mainnet");
  const tabB = new Surface("tab-b", "mainnet");
  const panel = new Surface("panel", "mainnet");
  const sim = new Sim({ legacy: false, putSucceeds: true }, "mainnet", [tabA, tabB, panel]);

  sim.explicitToggle(tabA, "testnet");
  for (const surface of sim.surfaces) sim.deliver(surface);
  sim.drain();
  assert.equal(tabA.local, "testnet");
  assert.equal(tabB.local, "testnet");
  assert.equal(panel.local, "testnet");
  assert.ok(tabA.transitions <= 1 && tabB.transitions <= 1 && panel.transitions <= 1);
});
