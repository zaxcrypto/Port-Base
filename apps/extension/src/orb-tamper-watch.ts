/**
 * Host-tamper detection for the floating orb.
 *
 * The orb's hosts are plain elements in a page Fazer does not control, so the page can restyle
 * them: `opacity: 0` leaves the orb invisible yet perfectly clickable - the clickjacker's exact
 * primitive - and transforms, filters or pointer-events achieve the rest. Legitimate state for
 * these properties is constant and known (the orb's own styles never dim, hide or transform the
 * hosts themselves; activity state lives inside the closed shadow tree), so any deviation is the
 * host page manipulating Fazer's UI. Detection tears the orb down entirely: no call accept, no
 * notification tap, nothing left to trick a click into.
 *
 * The pure inspection is exported separately from the DOM wiring so tests drive it directly.
 */

export interface HostComputedSnapshot {
  connected: boolean;
  display: string;
  visibility: string;
  opacity: string;
  transform: string;
  filter: string;
  clipPath: string;
  pointerEvents: string;
  position: string;
  zIndex: string;
}

export interface HostExpectation {
  /** Whether the host is supposed to be visible to the user right now. */
  expectVisible: boolean;
  /** The notify portal intentionally passes clicks through except on its rows. */
  expectPointerEventsNone?: boolean;
  /** z-index values this host legitimately carries (stacking depends on mount and state). */
  zIndexes: readonly string[];
}

export interface TamperVerdict {
  tampered: boolean;
  reason: string | null;
}

function opacityIsOne(opacity: string): boolean {
  // Comed-precision: browsers serialize as "1" but tolerate tiny float wobble from transitions.
  const value = Number.parseFloat(opacity);
  return Number.isFinite(value) && value > 0.99;
}

/**
 * Decides whether one host's computed style is still exactly what the orb itself produces.
 * Printing is exempted by the caller (print media legitimately hides the orb), never here.
 */
export function inspectOrbHost(snapshot: HostComputedSnapshot, expectation: HostExpectation): TamperVerdict {
  // A host that is not supposed to be visible right now (user disabled the orb, no notifications
  // to show) may legitimately sit detached or hidden - there is nothing to protect.
  if (!expectation.expectVisible) return { tampered: false, reason: null };
  if (!snapshot.connected) return { tampered: true, reason: "detached" };

  // Opacity and filter are the true clickjacking primitives: invisible but clickable.
  if (!opacityIsOne(snapshot.opacity)) return { tampered: true, reason: `opacity:${snapshot.opacity}` };
  if (snapshot.filter !== "none" && snapshot.filter !== "") return { tampered: true, reason: `filter:${snapshot.filter}` };
  // Everything else is integrity: a host that is hidden, moved, scaled or unclickable is not
  // the orb the user trusts, whatever the intent.
  if (snapshot.visibility !== "visible" && snapshot.visibility !== "") {
    return { tampered: true, reason: `visibility:${snapshot.visibility}` };
  }
  if (snapshot.display === "none") return { tampered: true, reason: "display:none" };
  if (snapshot.transform !== "none" && snapshot.transform !== "") {
    return { tampered: true, reason: `transform:${snapshot.transform}` };
  }
  if (snapshot.clipPath !== "none" && snapshot.clipPath !== "") {
    return { tampered: true, reason: `clip-path:${snapshot.clipPath}` };
  }
  if (!expectation.expectPointerEventsNone && snapshot.pointerEvents !== "auto") {
    return { tampered: true, reason: `pointer-events:${snapshot.pointerEvents}` };
  }
  if (expectation.expectPointerEventsNone && snapshot.pointerEvents !== "none") {
    return { tampered: true, reason: `pointer-events:${snapshot.pointerEvents}` };
  }
  if (snapshot.position !== "fixed") return { tampered: true, reason: `position:${snapshot.position}` };
  if (!expectation.zIndexes.includes(snapshot.zIndex)) return { tampered: true, reason: `z-index:${snapshot.zIndex}` };
  return { tampered: false, reason: null };
}

export interface TamperWatchHost {
  element: {
    isConnected: boolean;
  } & HTMLElement;
  expectVisible: () => boolean;
  expectPointerEventsNone?: boolean;
  zIndexes: () => readonly string[];
}

interface WatchEnvironment {
  hosts: () => TamperWatchHost[];
  onTamper: (reason: string) => void;
  intervalMs?: number;
  now?: () => number;
}

/**
 * Watches the orb hosts two ways: a MutationObserver fires the inspection the moment page DOM
 * surgery touches them, and a slow interval catches everything attributes do not show (host
 * stylesheets can flip computed style without ever mutating the elements).
 */
export function createOrbTamperWatch(env: WatchEnvironment): {
  teardown: () => void;
  checkNow: () => void;
  pause: () => void;
  resume: () => void;
} {
  const intervalMs = env.intervalMs ?? 800;
  let tornDown = false;
  let paused = false;
  let observer: MutationObserver | null = null;

  function snapshotOf(element: HTMLElement): HostComputedSnapshot {
    const computed = getComputedStyle(element);
    return {
      connected: element.isConnected,
      display: computed.display,
      visibility: computed.visibility,
      opacity: computed.opacity,
      transform: computed.transform,
      filter: computed.filter,
      clipPath: computed.clipPath ?? "none",
      pointerEvents: computed.pointerEvents,
      position: computed.position,
      zIndex: computed.zIndex,
    };
  }

  function checkNow(): void {
    if (tornDown || paused) return;
    // Print media legitimately hides the orb; nothing about a printout can be clickjacked.
    if (typeof matchMedia === "function" && matchMedia("print").matches) return;
    for (const host of env.hosts()) {
      const verdict = inspectOrbHost(snapshotOf(host.element), {
        expectVisible: host.expectVisible(),
        expectPointerEventsNone: host.expectPointerEventsNone ?? false,
        zIndexes: host.zIndexes(),
      });
      if (verdict.tampered) {
        tornDown = true;
        observer?.disconnect();
        clearInterval(timer);
        env.onTamper(verdict.reason ?? "unknown");
        return;
      }
    }
  }

  // Attribute surgery on a host triggers an immediate check, throttled so drag-frame position
  // writes never force style recalculation more than a few times a second. Removal of a host
  // from the document is caught by the interval below - sub-second exposure to a missing orb
  // is a degraded experience, never an exploitable one.
  let lastObserverCheckAt = 0;
  if (typeof MutationObserver !== "undefined") {
    observer = new MutationObserver(() => {
      const nowMs = Date.now();
      if (nowMs - lastObserverCheckAt < 250) return;
      lastObserverCheckAt = nowMs;
      queueMicrotask(checkNow);
    });
    // Observation binds whether or not the host is mounted yet: attribute surgery on a detached
    // element is still surgery, and the interval covers removal either way.
    for (const host of env.hosts()) {
      observer.observe(host.element, { attributes: true, attributeFilter: ["style", "class", "hidden"] });
    }
  }

  const timer = setInterval(checkNow, intervalMs);

  return {
    checkNow,
    // While the orb is intentionally hidden (settings off, fullscreen video) nothing it draws can
    // be clickjacked, so the watch stands down instead of flagging the hidden host as tampered.
    pause() {
      paused = true;
    },
    resume() {
      if (tornDown || !paused) return;
      paused = false;
      checkNow();
    },
    teardown() {
      tornDown = true;
      observer?.disconnect();
      clearInterval(timer);
    },
  };
}
