"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { isPinnedExtensionOrigin } from "@/lib/fazer-extension-ids";

/** The Fazer extension's popup or side panel, when it frames this page: its origin, from Chrome's ancestor list. */
function extensionFrame(): string | null {
  if (window.parent === window) return null;
  const origin = window.location.ancestorOrigins?.[0];
  return isPinnedExtensionOrigin(origin) ? origin : null;
}

/**
 * One of the extension's own settings, when this page is inside the extension's popup or side panel. The
 * extension keeps it and answers on `window.parent` (see apps/extension/src/settings-bridge.ts) with
 * `{ type: state, [field]: value }`. The value stays null until it answers, so outside the extension, or
 * with an extension too old to answer, there's nothing to show.
 */
function useExtensionSetting<T>(
  names: { get: string; set: string; state: string; field: string },
  valid: (value: unknown) => value is T,
): { value: T | null; set: (value: T) => void } {
  const [value, setValue] = useState<T | null>(null);
  const { get, set: setType, state, field } = names;

  useEffect(() => {
    const frame = extensionFrame();
    if (!frame) return;
    function onMessage(event: MessageEvent) {
      if (event.source !== window.parent || event.origin !== frame) return;
      const data: unknown = event.data;
      if (typeof data !== "object" || data === null) return;
      const message = data as Record<string, unknown>;
      if (message.type === state && valid(message[field])) setValue(message[field]);
    }
    window.addEventListener("message", onMessage);
    window.parent.postMessage({ type: get }, frame);
    return () => window.removeEventListener("message", onMessage);
  }, [get, state, field, valid]);

  const set = useCallback(
    (next: T) => {
      const frame = extensionFrame();
      if (!frame) return;
      setValue(next);
      window.parent.postMessage({ type: setType, [field]: next }, frame);
    },
    [setType, field],
  );

  return { value, set };
}

const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";
const FLOATING = { get: "fazer/floating/get", set: "fazer/floating/set", state: "fazer/floating", field: "visible" };

/** The extension's floating orb button on supported sites: whether it shows, and a way to turn it on or off. */
export function useFloatingButton(): { visible: boolean | null; set: (visible: boolean) => void } {
  const { value, set } = useExtensionSetting(FLOATING, isBoolean);
  return { visible: value, set };
}

const COMPANION_SIZE = {
  get: "fazer/companion-size/get",
  set: "fazer/companion-size/set",
  state: "fazer/companion-size/state",
  field: "size",
};
const validSize = (n: unknown): n is number =>
  typeof n === "number" && Number.isInteger(n) && n >= 60 && n <= 100;

export function useCompanionSize() {
  return useExtensionSetting(COMPANION_SIZE, validSize);
}

export type FloatingCompanion = "orb" | "mika";
const isCompanion = (value: unknown): value is FloatingCompanion => value === "orb" || value === "mika";
const COMPANION = {
  get: "fazer/companion/get",
  set: "fazer/companion/set",
  state: "fazer/companion/state",
  field: "companion",
};

/** The extension's floating companion style (`orb` or `mika`). Null when outside or on an older extension. */
export function useFloatingCompanion(): { companion: FloatingCompanion | null; set: (next: FloatingCompanion) => void } {
  const { value, set } = useExtensionSetting(COMPANION, isCompanion);
  return { companion: value, set };
}

/**
 * True when this page sits inside one of the extension's own frames (side panel or in-page pay
 * modal). Chrome's ancestor list is only readable in the browser, and frame containment can never
 * change during a document's lifetime, so the external store never needs to fire.
 */
export function useInExtensionFrame(): boolean {
  return useSyncExternalStore(
    () => () => {},
    () => extensionFrame() !== null,
    () => false,
  );
}

/**
 * Asks the extension to open the wallet in the browser's side panel: the frame holding this page
 * relays it to the worker, which opens the panel and closes the surface it came from. Outside the
 * extension there is no parent frame to ask, so this is a no-op.
 */
export function openWalletInSidePanel(): void {
  const frame = extensionFrame();
  if (!frame) return;
  window.parent.postMessage({ type: "fazer/open-side-panel" }, frame);
}

/**
 * Asks the extension to open the Orb Websites settings page (`options.html`) where users manage
 * the built-in/custom domain allowlist and the opt-in "Enable Orb on all websites" toggle.
 */
export function openExtensionOrbWebsites(): void {
  const frame = extensionFrame();
  if (!frame) return;
  window.parent.postMessage({ type: "fazer/orb-sites/open-options" }, frame);
}

export interface OrbSitesPrefs {
  customDomains: string[];
  allSites: boolean;
}

const DEFAULT_ORB_SITES: OrbSitesPrefs = { customDomains: [], allSites: false };

function parseOrbSitesPrefs(raw: unknown): OrbSitesPrefs {
  if (typeof raw !== "object" || raw === null) return DEFAULT_ORB_SITES;
  const data = raw as Record<string, unknown>;
  const customDomains = Array.isArray(data.customDomains)
    ? data.customDomains.filter((entry): entry is string => typeof entry === "string")
    : [];
  return {
    customDomains,
    allSites: data.allSites === true,
  };
}

/**
 * Reads and updates the extension's Orb Websites preferences directly inside the framed Side Panel
 * Settings UI via `window.parent` (`apps/extension/src/settings-bridge.ts`).
 */
export function useOrbWebsites(enabled = true): {
  prefs: OrbSitesPrefs;
  error: string | null;
  busy: boolean;
  addDomain: (domain: string) => void;
  removeDomain: (domain: string) => void;
  setAllSites: (allSites: boolean) => void;
  clearError: () => void;
} {
  const [prefs, setPrefs] = useState<OrbSitesPrefs>(DEFAULT_ORB_SITES);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    const frame = extensionFrame();
    if (!frame) return;
    function onMessage(event: MessageEvent) {
      if (event.source !== window.parent || event.origin !== frame) return;
      const data: unknown = event.data;
      if (typeof data !== "object" || data === null) return;
      const message = data as Record<string, unknown>;
      if (message.type !== "fazer/orb-sites/state") return;
      setPrefs(parseOrbSitesPrefs(message.prefs));
      setError(typeof message.error === "string" && message.error.length > 0 ? message.error : null);
      setBusy(false);
    }
    window.addEventListener("message", onMessage);
    window.parent.postMessage({ type: "fazer/orb-sites/get" }, frame);
    return () => window.removeEventListener("message", onMessage);
  }, [enabled]);

  const addDomain = useCallback((domain: string) => {
    const frame = extensionFrame();
    if (!frame) return;
    setError(null);
    setBusy(true);
    window.parent.postMessage({ type: "fazer/orb-sites/add", domain }, frame);
  }, []);

  const removeDomain = useCallback((domain: string) => {
    const frame = extensionFrame();
    if (!frame) return;
    setError(null);
    setBusy(true);
    window.parent.postMessage({ type: "fazer/orb-sites/remove", domain }, frame);
  }, []);

  const setAllSites = useCallback((allSites: boolean) => {
    const frame = extensionFrame();
    if (!frame) return;
    setError(null);
    setBusy(true);
    window.parent.postMessage({ type: "fazer/orb-sites/set-all", allSites }, frame);
  }, []);

  const clearError = useCallback(() => setError(null), []);

  return { prefs, error, busy, addDomain, removeDomain, setAllSites, clearError };
}
