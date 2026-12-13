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

/** The extension's floating wallet button on X: whether it shows, and a way to turn it on or off. */
export function useFloatingButton(): { visible: boolean | null; set: (visible: boolean) => void } {
  const { value, set } = useExtensionSetting(FLOATING, isBoolean);
  return { visible: value, set };
}

export type ExtensionMode = "floating" | "popup";

const isExtensionMode = (value: unknown): value is ExtensionMode => value === "floating" || value === "popup";
const EXT_MODE = { get: "fazer/extension-mode/get", set: "fazer/extension-mode/set", state: "fazer/extension-mode", field: "mode" };

/** The extension's display mode: which single wallet surface opens, and a way to pick it. */
export function useExtensionMode(): { mode: ExtensionMode | null; set: (mode: ExtensionMode) => void } {
  const { value, set } = useExtensionSetting(EXT_MODE, isExtensionMode);
  return { mode: value, set };
}

/**
 * True when this page sits inside one of the extension's own frames (popup, floating wallet, side
 * panel). Chrome's ancestor list is only readable in the browser, and frame containment can never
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
